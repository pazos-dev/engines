import Service from "../../core/domain/service/service.js";
import { encodeServiceCursor } from "../../core/domain/service/serviceCursor.js";
import type { ServiceFilter, ServicePage } from "../../core/domain/service/serviceQuery.js";
import ServiceVariant, {
  type ServiceTargetValue,
} from "../../core/domain/service/serviceVariant.js";
import { foldText } from "../../core/domain/shared/foldText.js";
import { assertSchemaName } from "../createSchema.js";
import type { CatalogSchemas } from "../schemas/index.js";
import { inSnapshot, type SqlSession } from "../session.js";
import { groupRows } from "../shared/index.js";

/** La fila del servicio, sin sus listas. */
type ServiceRow = {
  id: string;
  name: string;
  category_id: string | null;
  estimated_time_min: number | null;
};

/** Una variante guardada, sin su objetivo. */
type VariantRow = {
  id: string;
  service_id: string;
  name: string;
  estimated_time_min: number | null;
};

/** Un par del objetivo de una variante. */
type TargetRow = {
  service_variant_id: string;
  attribute_id: string;
  value: string;
};

/** Una categoría de repuesto del servicio. */
type SpareCategoryRow = {
  service_id: string;
  category_id: string;
};

/** Un repuesto extra del servicio. */
type SparePartRow = {
  service_id: string;
  article_id: string;
};

/** Una fila de la ventana: el id y lo que el cursor necesita de ella (S7). */
type WindowRow = {
  id: string;
  name_folded: string;
};

/**
 * Lee los servicios guardados en PostgreSQL y los reconstruye enteros.
 *
 * Es la única forma de armar el agregado: el repositorio de escritura le delega las
 * lecturas, así no hay dos recorridos que puedan discrepar en cómo se juntan el
 * servicio, sus variantes, el objetivo de cada una y sus repuestos (S9).
 *
 * La búsqueda filtra y ordena por `name_folded`, la columna que escribe el repositorio
 * con `foldText`: la base no pliega, así que la regla es la misma que la del adaptador
 * en memoria. El filtro de texto usa `strpos` y no `like`, porque un nombre con `%` o
 * `_` no tiene por qué ser un comodín. La ventana y el total se leen en la misma foto
 * que el agregado (S9).
 *
 * Cada sentencia nombra el esquema de los servicios, así que ninguna depende del
 * `search_path` de la conexión.
 */
export default class PostgresServiceQueries {
  /** El esquema de los servicios, ya validado como identificador. */
  private readonly own: string;

  constructor(
    private readonly session: SqlSession,
    schemas: CatalogSchemas,
  ) {
    this.own = assertSchemaName(schemas.services);
  }

  async findById(id: string): Promise<Service | null> {
    return inSnapshot(this.session, async () => {
      const found = await this.load([id]);

      return found[0] ?? null;
    });
  }

  async findAll(): Promise<readonly Service[]> {
    return inSnapshot(this.session, async () => {
      const { rows } = await this.session.query<{ id: string }>(
        `select id from ${this.own}.services order by id collate "C"`,
      );

      return this.load(rows.map((row) => row.id));
    });
  }

  async search(filter: ServiceFilter): Promise<ServicePage> {
    const folded = filter.text === undefined ? null : foldText(filter.text);
    const baseConditions: string[] = [];
    const baseParams: unknown[] = [];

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
      // coincide solo con los globales, igual que el adaptador en memoria (S7).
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

        // La comparación keyset lleva `collate "C"` en los parámetros porque es la
        // colación del índice y del `ORDER BY`.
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

      return {
        // La ventana conserva el orden de la consulta, no el del mapa.
        items: await this.load(delivered.map((row) => row.id)),
        // Total del filtro completo, no el de la ventana devuelta.
        total: count.rows[0]?.total ?? 0,
        // La última página no emite cursor: no hay nada después.
        nextCursor:
          page.rows.length > filter.limit && last !== undefined
            ? encodeServiceCursor({ nameFolded: last.name_folded, id: last.id })
            : null,
      };
    });
  }

  /** La cláusula `where` con las condiciones dadas, o vacía si no hay ninguna. */
  private whereOf(conditions: readonly string[]): string {
    return conditions.length === 0 ? "" : `\n         where ${conditions.join(" and ")}`;
  }

  /** Los servicios de esos ids, reconstruidos y en el orden pedido. */
  private async load(ids: readonly string[]): Promise<readonly Service[]> {
    if (ids.length === 0) {
      return [];
    }

    const { rows } = await this.session.query<ServiceRow>(
      `select id, name, category_id, estimated_time_min from ${this.own}.services
        where id = any($1::text[])`,
      [ids],
    );
    const rebuilt = await this.rebuild(rows);

    return ids.flatMap((id) => {
      const service = rebuilt.get(id);

      return service === undefined ? [] : [service];
    });
  }

  /** Reconstruye los agregados de esas filas con sus listas ordenadas. */
  private async rebuild(rows: readonly ServiceRow[]): Promise<Map<string, Service>> {
    const serviceOf = new Map<string, Service>();

    if (rows.length === 0) {
      return serviceOf;
    }

    const serviceIds = rows.map((row) => row.id);

    // En serie: la conexión de la foto corre una consulta por vez.
    const variants = await this.variantsOf(serviceIds);
    const spareCategories = await this.spareCategoriesOf(serviceIds);
    const spareParts = await this.sparePartsOf(serviceIds);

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

  /** Las variantes de esos servicios con su objetivo, en orden. */
  private async variantsOf(
    serviceIds: readonly string[],
  ): Promise<Map<string, readonly ServiceVariant[]>> {
    const { rows } = await this.session.query<VariantRow>(
      `select id, service_id, name, estimated_time_min from ${this.own}.service_variants
        where service_id = any($1::text[])
        order by service_id, position`,
      [serviceIds],
    );

    if (rows.length === 0) {
      return new Map();
    }

    const targets = await this.targetsOf(rows.map((row) => row.id));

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

  /** Los pares del objetivo de esas variantes, en su orden. */
  private async targetsOf(
    variantIds: readonly string[],
  ): Promise<Map<string, readonly ServiceTargetValue[]>> {
    const { rows } = await this.session.query<TargetRow>(
      `select service_variant_id, attribute_id, value from ${this.own}.service_variant_targets
        where service_variant_id = any($1::text[])
        order by service_variant_id, position`,
      [variantIds],
    );

    return groupRows(
      rows,
      (row) => row.service_variant_id,
      (row) => ({ attributeId: row.attribute_id, value: row.value }),
    );
  }

  /** Las categorías de repuesto de esos servicios, en orden. */
  private async spareCategoriesOf(
    serviceIds: readonly string[],
  ): Promise<Map<string, readonly string[]>> {
    const { rows } = await this.session.query<SpareCategoryRow>(
      `select service_id, category_id from ${this.own}.service_spare_categories
        where service_id = any($1::text[])
        order by service_id, position`,
      [serviceIds],
    );

    return groupRows(
      rows,
      (row) => row.service_id,
      (row) => row.category_id,
    );
  }

  /** Los repuestos extra de esos servicios, en orden. */
  private async sparePartsOf(
    serviceIds: readonly string[],
  ): Promise<Map<string, readonly string[]>> {
    const { rows } = await this.session.query<SparePartRow>(
      `select service_id, article_id from ${this.own}.service_spare_parts
        where service_id = any($1::text[])
        order by service_id, position`,
      [serviceIds],
    );

    return groupRows(
      rows,
      (row) => row.service_id,
      (row) => row.article_id,
    );
  }
}
