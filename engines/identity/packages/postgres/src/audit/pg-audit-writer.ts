import type { AuditEntry, AuditWriter } from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";

/**
 * Escritura de auditoria de seguridad sobre `security_audit` (D37, S6, A6).
 *
 * La entrada es cerrada: accion, recurso, actor, compania, instante, cambios, resultado y
 * correlacion. No hay `payload` ni `metadata` libres, asi que el adaptador no tiene donde guardar un
 * secreto aunque el caso de uso se equivocara. `changes` se persiste siempre como arreglo jsonb.
 *
 * Usa `PgDatabase`, asi que una escritura dentro de una unidad de trabajo entra en la misma
 * transaccion y se revierte con el hecho; un rechazo que el caso de uso escribe despues del rollback
 * corre en autocommit y sobrevive.
 */
export class PgAuditWriter implements AuditWriter {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async record(entry: AuditEntry): Promise<void> {
    await this.#database.query(
      `insert into security_audit
         (occurred_at, actor_user_id, company_id, action, resource_type, resource_id, changes,
          result, correlation_id)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
      [
        new Date(entry.occurredAt),
        entry.actorUserId ?? null,
        entry.companyId ?? null,
        entry.action,
        entry.resourceType,
        entry.resourceId,
        JSON.stringify(entry.changes),
        entry.result ?? null,
        entry.correlationId ?? null,
      ],
    );
  }
}
