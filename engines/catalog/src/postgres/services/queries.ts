import { encodeServiceCursor } from "../../core/application/service/serviceCursor.js";
import type { ServiceFilter, ServicePage } from "../../core/application/service/serviceQuery.js";
import type { ServiceState } from "../../core/application/service/serviceRepository.js";
import Service from "../../core/domain/service/service.js";
import ServiceVariant, {
  type ServiceTargetValue,
} from "../../core/domain/service/serviceVariant.js";
import { foldText } from "../../core/domain/shared/foldText.js";
import { assertSchemaName } from "../createSchema.js";
import type { CatalogSchemas } from "../schemas/index.js";
import { inSnapshot, type CatalogSession } from "../session.js";
import { groupRows } from "../shared/index.js";

type ServiceRow = {
  id: string;
  name: string;
  category_id: string | null;
  estimated_time_min: number | null;
  revision: number;
};

type VariantRow = {
  id: string;
  service_id: string;
  name: string;
  estimated_time_min: number | null;
};

type TargetRow = {
  service_variant_id: string;
  attribute_id: string;
  value: string;
};

type SpareCategoryRow = {
  service_id: string;
  category_id: string;
};

type SparePartRow = {
  service_id: string;
  article_id: string;
};

type WindowRow = {
  id: string;
  name_folded: string;
};

/**
 * Lee servicios de PostgreSQL y reconstruye el agregado completo.
 *
 * La búsqueda usa `name_folded` y `strpos` y no `like`, para que `%` y `_` sean texto
 * literal. Toda sentencia filtra por compañía (S6).
 */
export default class PostgresServiceQueries {
  private readonly own: string;

  constructor(
    private readonly session: CatalogSession,
    schemas: CatalogSchemas,
  ) {
    this.own = assertSchemaName(schemas.services);
  }

  async findById(id: string): Promise<Service | null> {
    this.session.requireCompany();
    return (await this.stateOf(id))?.service ?? null;
  }

  async stateOf(id: string): Promise<ServiceState | null> {
    const company = this.session.requireCompany().value;

    return inSnapshot(
      this.session,
      async () => (await this.statesOf([id], company)).get(id) ?? null,
    );
  }

  async findAll(): Promise<readonly Service[]> {
    const company = this.session.requireCompany().value;

    return inSnapshot(this.session, async () => {
      const { rows } = await this.session.query<{ id: string }>(
        `select id from ${this.own}.services
          where company_id = $1
          order by id collate "C"`,
        [company],
      );
      const states = await this.statesOf(
        rows.map((row) => row.id),
        company,
      );

      return rows.flatMap((row) => {
        const state = states.get(row.id);

        return state === undefined ? [] : [state.service];
      });
    });
  }

  async search(filter: ServiceFilter): Promise<ServicePage> {
    const company = this.session.requireCompany().value;
    const folded = filter.text === undefined ? null : foldText(filter.text);
    const baseConditions: string[] = ["company_id = $1"];
    const baseParams: unknown[] = [company];

    if (folded !== null) {
      baseParams.push(folded);
      baseConditions.push(`strpos(name_folded, $${baseParams.length}) > 0`);
    }

    if (filter.categoryIds !== undefined) {
      baseParams.push(filter.categoryIds);
      const categoryAt = baseParams.length;
      baseParams.push(filter.includeGlobal === true);
      const globalAt = baseParams.length;

      // Lista vacía sin `includeGlobal` no coincide con ninguno; con `includeGlobal`
      // coincide solo con los globales.
      baseConditions.push(
        `(category_id = any($${categoryAt}::text[]) or ($${globalAt}::boolean and category_id is null))`,
      );
    }

    return inSnapshot(this.session, async () => {
      // En serie: la conexión de la foto corre una consulta por vez.
      const windowConditions = [...baseConditions];
      const windowParams = [...baseParams];

      if (filter.cursor !== undefined) {
        windowParams.push(filter.cursor.nameFolded);
        const nameAt = windowParams.length;
        windowParams.push(filter.cursor.id);
        const idAt = windowParams.length;

        // La comparación keyset lleva `collate "C"` porque es la colación del índice y del orden.
        windowConditions.push(`(name_folded, id) > ($${nameAt} collate "C", $${idAt} collate "C")`);
      }

      const limitAt = windowParams.length + 1;
      windowParams.push(filter.limit + 1);

      const page = await this.session.query<WindowRow>(
        `select id, name_folded from ${this.own}.services${this.whereOf(windowConditions)}
          order by name_folded collate "C", id collate "C"
          limit $${limitAt}`,
        windowParams,
      );
      const count = await this.session.query<{ total: number }>(
        `select count(*)::int as total from ${this.own}.services${this.whereOf(baseConditions)}`,
        baseParams,
      );
      const delivered = page.rows.slice(0, filter.limit);
      const last = delivered[delivered.length - 1];
      const states = await this.statesOf(
        delivered.map((row) => row.id),
        company,
      );

      return {
        items: delivered.flatMap((row) => {
          const state = states.get(row.id);

          return state === undefined ? [] : [state.service];
        }),
        total: count.rows[0]?.total ?? 0,
        nextCursor:
          page.rows.length > filter.limit && last !== undefined
            ? encodeServiceCursor({ nameFolded: last.name_folded, id: last.id })
            : null,
      };
    });
  }

  private whereOf(conditions: readonly string[]): string {
    return conditions.length === 0 ? "" : `\n         where ${conditions.join(" and ")}`;
  }

  private async statesOf(
    ids: readonly string[],
    company: string,
  ): Promise<Map<string, ServiceState>> {
    const states = new Map<string, ServiceState>();

    if (ids.length === 0) {
      return states;
    }

    const { rows } = await this.session.query<ServiceRow>(
      `select id, name, category_id, estimated_time_min, revision from ${this.own}.services
        where company_id = $1 and id = any($2::text[])`,
      [company, ids],
    );

    if (rows.length === 0) {
      return states;
    }

    const rebuilt = await this.rebuild(rows, company);

    for (const row of rows) {
      const service = rebuilt.get(row.id);

      if (service !== undefined) {
        states.set(row.id, { service, revision: row.revision });
      }
    }

    return states;
  }

  private async rebuild(
    rows: readonly ServiceRow[],
    company: string,
  ): Promise<Map<string, Service>> {
    const serviceOf = new Map<string, Service>();

    if (rows.length === 0) {
      return serviceOf;
    }

    const serviceIds = rows.map((row) => row.id);

    // En serie: la conexión de la foto corre una consulta por vez.
    const variants = await this.variantsOf(serviceIds, company);
    const spareCategories = await this.spareCategoriesOf(serviceIds, company);
    const spareParts = await this.sparePartsOf(serviceIds, company);

    for (const row of rows) {
      serviceOf.set(
        row.id,
        new Service({
          id: row.id,
          name: row.name,
          categoryId: row.category_id,
          estimatedTimeMin: row.estimated_time_min,
          variants: variants.get(row.id) ?? [],
          spareCategoryIds: spareCategories.get(row.id) ?? [],
          sparePartIds: spareParts.get(row.id) ?? [],
        }),
      );
    }

    return serviceOf;
  }

  private async variantsOf(
    serviceIds: readonly string[],
    company: string,
  ): Promise<Map<string, readonly ServiceVariant[]>> {
    const { rows } = await this.session.query<VariantRow>(
      `select id, service_id, name, estimated_time_min from ${this.own}.service_variants
        where company_id = $1 and service_id = any($2::text[])
        order by service_id, position`,
      [company, serviceIds],
    );

    if (rows.length === 0) {
      return new Map();
    }

    const targets = await this.targetsOf(
      rows.map((row) => row.id),
      company,
    );

    return groupRows(
      rows,
      (row) => row.service_id,
      (row) =>
        new ServiceVariant({
          id: row.id,
          name: row.name,
          target: targets.get(row.id) ?? [],
          estimatedTimeMin: row.estimated_time_min,
        }),
    );
  }

  private async targetsOf(
    variantIds: readonly string[],
    company: string,
  ): Promise<Map<string, readonly ServiceTargetValue[]>> {
    const { rows } = await this.session.query<TargetRow>(
      `select service_variant_id, attribute_id, value from ${this.own}.service_variant_targets
        where company_id = $1 and service_variant_id = any($2::text[])
        order by service_variant_id, position`,
      [company, variantIds],
    );

    return groupRows(
      rows,
      (row) => row.service_variant_id,
      (row) => ({ attributeId: row.attribute_id, value: row.value }),
    );
  }

  private async spareCategoriesOf(
    serviceIds: readonly string[],
    company: string,
  ): Promise<Map<string, readonly string[]>> {
    const { rows } = await this.session.query<SpareCategoryRow>(
      `select service_id, category_id from ${this.own}.service_spare_categories
        where company_id = $1 and service_id = any($2::text[])
        order by service_id, position`,
      [company, serviceIds],
    );

    return groupRows(
      rows,
      (row) => row.service_id,
      (row) => row.category_id,
    );
  }

  private async sparePartsOf(
    serviceIds: readonly string[],
    company: string,
  ): Promise<Map<string, readonly string[]>> {
    const { rows } = await this.session.query<SparePartRow>(
      `select service_id, article_id from ${this.own}.service_spare_parts
        where company_id = $1 and service_id = any($2::text[])
        order by service_id, position`,
      [company, serviceIds],
    );

    return groupRows(
      rows,
      (row) => row.service_id,
      (row) => row.article_id,
    );
  }
}
