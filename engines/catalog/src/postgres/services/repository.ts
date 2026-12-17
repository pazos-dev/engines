import {
  ServiceAlreadyExistsError,
  ServiceNotFoundError,
  ServiceStaleError,
} from "../../core/application/service/serviceErrors.js";
import type { ServiceFilter, ServicePage } from "../../core/application/service/serviceQuery.js";
import type ServiceRepository from "../../core/application/service/serviceRepository.js";
import type { ServiceState } from "../../core/application/service/serviceRepository.js";
import { comparableValue } from "../../core/domain/compatibility/compatibility.js";
import type Service from "../../core/domain/service/service.js";
import { foldText } from "../../core/domain/shared/foldText.js";
import { assertSchemaName } from "../createSchema.js";
import type { CatalogSchemas } from "../schemas/index.js";
import type { CatalogSession } from "../session.js";
import { foreignKeyViolation, PostgresConstraintError, uniqueViolation } from "../shared/index.js";
import PostgresServiceQueries from "./queries.js";

/** La primera revision de un servicio: la del alta. */
const FIRST_REVISION = 1;

/**
 * Guarda y elimina servicios en PostgreSQL.
 *
 * Los hijos se reemplazan enteros dentro de la misma transacción: un rechazo revierte
 * también la fila raíz. La revision se actualiza con compare-and-swap.
 */
export default class PostgresServiceRepository implements ServiceRepository {
  private readonly queries: PostgresServiceQueries;
  private readonly own: string;

  constructor(
    private readonly session: CatalogSession,
    schemas: CatalogSchemas,
  ) {
    this.own = assertSchemaName(schemas.services);
    this.queries = new PostgresServiceQueries(session, schemas);
  }

  async findById(id: string): Promise<Service | null> {
    this.session.requireCompany();
    return this.queries.findById(id);
  }

  async stateOf(id: string): Promise<ServiceState | null> {
    this.session.requireCompany();
    return this.queries.stateOf(id);
  }

  async findAll(): Promise<readonly Service[]> {
    this.session.requireCompany();
    return this.queries.findAll();
  }

  async search(filter: ServiceFilter): Promise<ServicePage> {
    this.session.requireCompany();
    return this.queries.search(filter);
  }

  async insert(service: Service): Promise<void> {
    const company = this.session.requireCompany().value;

    try {
      await this.session.transaction(async () => {
        await this.session.query(
          `insert into ${this.own}.services
             (company_id, id, name, name_folded, category_id, estimated_time_min, revision)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [
            company,
            service.id,
            service.name,
            foldText(service.name),
            service.categoryId,
            service.estimatedTimeMin,
            FIRST_REVISION,
          ],
        );

        await this.replaceVariants(service, company);
        await this.replaceSpareCategories(service, company);
        await this.replaceSpareParts(service, company);
      });
    } catch (error) {
      throw this.translate(error, service, true);
    }
  }

  async update(service: Service, expectedRevision: number): Promise<void> {
    const company = this.session.requireCompany().value;

    try {
      await this.session.transaction(async () => {
        const written = await this.session.query(
          `update ${this.own}.services
              set name = $4,
                  name_folded = $5,
                  category_id = $6,
                  estimated_time_min = $7,
                  revision = revision + 1
            where company_id = $1 and id = $2 and revision = $3`,
          [
            company,
            service.id,
            expectedRevision,
            service.name,
            foldText(service.name),
            service.categoryId,
            service.estimatedTimeMin,
          ],
        );

        if ((written.rowCount ?? 0) === 0) {
          throw await this.rejectionOf(service.id, expectedRevision, company);
        }

        await this.replaceVariants(service, company);
        await this.replaceSpareCategories(service, company);
        await this.replaceSpareParts(service, company);
      });
    } catch (error) {
      throw this.translate(error, service, false);
    }
  }

  async remove(id: string): Promise<void> {
    const company = this.session.requireCompany().value;

    await this.session.transaction(async () => {
      await this.session.query(
        `delete from ${this.own}.services where company_id = $1 and id = $2`,
        [company, id],
      );
    });
  }

  private async rejectionOf(id: string, expectedRevision: number, company: string): Promise<Error> {
    const { rows } = await this.session.query<{ revision: number }>(
      `select revision from ${this.own}.services
        where company_id = $1 and id = $2`,
      [company, id],
    );

    if (rows[0] === undefined) {
      return new ServiceNotFoundError(id);
    }

    return new ServiceStaleError(id, expectedRevision);
  }

  private async replaceVariants(service: Service, company: string): Promise<void> {
    // La cascada de `service_variants` se lleva los objetivos de las variantes viejas.
    await this.session.query(
      `delete from ${this.own}.service_variants
        where company_id = $1 and service_id = $2`,
      [company, service.id],
    );

    if (service.variants.length === 0) {
      return;
    }

    await this.session.query(
      `insert into ${this.own}.service_variants
         (company_id, service_id, position, id, name, estimated_time_min)
       select $1, $2, (position - 1)::int, id, name, estimated_time_min
         from unnest($3::text[], $4::text[], $5::int[]) with ordinality
           as declared (id, name, estimated_time_min, position)`,
      [
        company,
        service.id,
        service.variants.map((variant) => variant.id),
        service.variants.map((variant) => variant.name),
        service.variants.map((variant) => variant.estimatedTimeMin),
      ],
    );

    const targets = service.variants.flatMap((variant) =>
      variant.target.map((pair, slot) => ({
        variantId: variant.id,
        slot,
        attributeId: pair.attributeId,
        value: pair.value,
        valueFolded: comparableValue(pair.value),
      })),
    );

    if (targets.length === 0) {
      return;
    }

    await this.session.query(
      `insert into ${this.own}.service_variant_targets
         (company_id, service_variant_id, position, attribute_id, value, value_folded)
       select $1, variant_id, slot, attribute_id, value, value_folded
         from unnest($2::text[], $3::int[], $4::text[], $5::text[], $6::text[])
           as declared (variant_id, slot, attribute_id, value, value_folded)`,
      [
        company,
        targets.map((target) => target.variantId),
        targets.map((target) => target.slot),
        targets.map((target) => target.attributeId),
        targets.map((target) => target.value),
        targets.map((target) => target.valueFolded),
      ],
    );
  }

  private async replaceSpareCategories(service: Service, company: string): Promise<void> {
    await this.session.query(
      `delete from ${this.own}.service_spare_categories
        where company_id = $1 and service_id = $2`,
      [company, service.id],
    );

    if (service.spareCategoryIds.length === 0) {
      return;
    }

    await this.session.query(
      `insert into ${this.own}.service_spare_categories
         (company_id, service_id, position, category_id)
       select $1, $2, (position - 1)::int, category_id
         from unnest($3::text[]) with ordinality as declared (category_id, position)`,
      [company, service.id, service.spareCategoryIds],
    );
  }

  private async replaceSpareParts(service: Service, company: string): Promise<void> {
    await this.session.query(
      `delete from ${this.own}.service_spare_parts
        where company_id = $1 and service_id = $2`,
      [company, service.id],
    );

    if (service.sparePartIds.length === 0) {
      return;
    }

    await this.session.query(
      `insert into ${this.own}.service_spare_parts
         (company_id, service_id, position, article_id)
       select $1, $2, (position - 1)::int, article_id
         from unnest($3::text[]) with ordinality as declared (article_id, position)`,
      [company, service.id, service.sparePartIds],
    );
  }

  private translate(error: unknown, service: Service, inserting: boolean): unknown {
    if (foreignKeyViolation(error)) {
      return new PostgresConstraintError(
        `la categoría ${service.categoryId} no está guardada: el servicio ${service.id} no se puede guardar sin ella`,
        { cause: error },
      );
    }

    const violation = uniqueViolation(error);

    if (violation === null) {
      return error;
    }

    if (inserting && violation.constraint === "services_pkey") {
      return new ServiceAlreadyExistsError(service.id, { cause: error });
    }

    return new PostgresConstraintError(
      `la restricción ${violation.constraint} rechazó el servicio ${service.id}`,
      { cause: error },
    );
  }
}
