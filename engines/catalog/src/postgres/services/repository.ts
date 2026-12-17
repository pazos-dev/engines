import type { ServiceFilter, ServicePage } from "../../core/application/service/serviceQuery.js";
import type ServiceRepository from "../../core/application/service/serviceRepository.js";
import { comparableValue } from "../../core/domain/compatibility/compatibility.js";
import type Service from "../../core/domain/service/service.js";
import { foldText } from "../../core/domain/shared/foldText.js";
import { assertSchemaName } from "../createSchema.js";
import type { CatalogSchemas } from "../schemas/index.js";
import type { SqlSession } from "../session.js";
import { foreignKeyViolation, PostgresConstraintError, uniqueViolation } from "../shared/index.js";
import PostgresServiceQueries from "./queries.js";

/**
 * Guarda y elimina servicios en PostgreSQL.
 *
 * Los hijos se reemplazan enteros dentro de la misma transacción: un rechazo revierte
 * también la fila raíz.
 */
export default class PostgresServiceRepository implements ServiceRepository {
  private readonly queries: PostgresServiceQueries;
  private readonly own: string;

  constructor(
    private readonly session: SqlSession,
    schemas: CatalogSchemas,
  ) {
    this.own = assertSchemaName(schemas.services);
    this.queries = new PostgresServiceQueries(session, schemas);
  }

  async findById(id: string): Promise<Service | null> {
    return this.queries.findById(id);
  }

  async findAll(): Promise<readonly Service[]> {
    return this.queries.findAll();
  }

  async search(filter: ServiceFilter): Promise<ServicePage> {
    return this.queries.search(filter);
  }

  async save(service: Service): Promise<void> {
    try {
      await this.session.transaction(async () => {
        await this.session.query(
          `insert into ${this.own}.services (id, name, name_folded, category_id, estimated_time_min)
         values ($1, $2, $3, $4, $5)
         on conflict (id) do update
           set name = excluded.name,
               name_folded = excluded.name_folded,
               category_id = excluded.category_id,
               estimated_time_min = excluded.estimated_time_min`,
          [
            service.id,
            service.name,
            foldText(service.name),
            service.categoryId,
            service.estimatedTimeMin,
          ],
        );

        await this.replaceVariants(service);
        await this.replaceSpareCategories(service);
        await this.replaceSpareParts(service);
      });
    } catch (error) {
      throw this.translate(error, service);
    }
  }

  async remove(id: string): Promise<void> {
    await this.session.transaction(async () => {
      await this.session.query(`delete from ${this.own}.services where id = $1`, [id]);
    });
  }

  private async replaceVariants(service: Service): Promise<void> {
    // La cascada de `service_variants` se lleva los objetivos de las variantes viejas.
    await this.session.query(`delete from ${this.own}.service_variants where service_id = $1`, [
      service.id,
    ]);

    if (service.variants.length === 0) {
      return;
    }

    await this.session.query(
      `insert into ${this.own}.service_variants
         (service_id, position, id, name, estimated_time_min)
       select $1, (position - 1)::int, id, name, estimated_time_min
         from unnest($2::text[], $3::text[], $4::int[]) with ordinality
           as declared (id, name, estimated_time_min, position)`,
      [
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
         (service_variant_id, position, attribute_id, value, value_folded)
       select variant_id, slot, attribute_id, value, value_folded
         from unnest($1::text[], $2::int[], $3::text[], $4::text[], $5::text[])
           as declared (variant_id, slot, attribute_id, value, value_folded)`,
      [
        targets.map((target) => target.variantId),
        targets.map((target) => target.slot),
        targets.map((target) => target.attributeId),
        targets.map((target) => target.value),
        targets.map((target) => target.valueFolded),
      ],
    );
  }

  private async replaceSpareCategories(service: Service): Promise<void> {
    await this.session.query(
      `delete from ${this.own}.service_spare_categories where service_id = $1`,
      [service.id],
    );

    if (service.spareCategoryIds.length === 0) {
      return;
    }

    await this.session.query(
      `insert into ${this.own}.service_spare_categories (service_id, position, category_id)
       select $1, (position - 1)::int, category_id
         from unnest($2::text[]) with ordinality as declared (category_id, position)`,
      [service.id, service.spareCategoryIds],
    );
  }

  private async replaceSpareParts(service: Service): Promise<void> {
    await this.session.query(`delete from ${this.own}.service_spare_parts where service_id = $1`, [
      service.id,
    ]);

    if (service.sparePartIds.length === 0) {
      return;
    }

    await this.session.query(
      `insert into ${this.own}.service_spare_parts (service_id, position, article_id)
       select $1, (position - 1)::int, article_id
         from unnest($2::text[]) with ordinality as declared (article_id, position)`,
      [service.id, service.sparePartIds],
    );
  }

  private translate(error: unknown, service: Service): unknown {
    if (foreignKeyViolation(error)) {
      return new PostgresConstraintError(
        `la categoría ${service.categoryId} no está guardada: el servicio ${service.id} no se puede guardar sin ella`,
        { cause: error },
      );
    }

    const violation = uniqueViolation(error);

    if (violation !== null) {
      return new PostgresConstraintError(
        `la restricción ${violation.constraint} rechazó el servicio ${service.id}`,
        { cause: error },
      );
    }

    return error;
  }
}
