import { randomUUID } from "node:crypto";

import { IdempotencyError } from "@pazos-dev/workorder-core";
import type {
  IdempotencyClaimRequest,
  IdempotencyClaimResult,
  IdempotencyCompleteRequest,
  IdempotencyStore,
} from "@pazos-dev/workorder-core";

import { WorkOrderPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";

interface IdempotencyRow {
  readonly request_fingerprint: string;
  readonly status: string;
  readonly result_ref: string | null;
  readonly result: unknown;
}

/**
 * Claves idempotentes sobre `workorder.idempotency_keys`.
 *
 * `claim` inserta con `ON CONFLICT DO NOTHING` dentro de la transaccion del efecto; si la clave ya
 * existe, bloquea la fila y resuelve por fingerprint. Un rollback descarta la clave junto con el
 * efecto. `complete` solo actualiza la reclamacion vigente (`claim_id` + `in_progress`).
 */
export class PgIdempotencyStore implements IdempotencyStore {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async claim(request: IdempotencyClaimRequest): Promise<IdempotencyClaimResult> {
    const scope = this.#session.requireScope();
    const operationId = randomUUID();
    const claimId = randomUUID();
    const inserted = await this.#session.query<{ operation_id: string; claim_id: string }>(
      `insert into workorder.idempotency_keys
         (company_id, scope, operation, key, request_fingerprint, status, operation_id, claim_id,
          claimed_at)
       values ($1, $2, $3, $4, $5, 'in_progress', $6, $7, now())
       on conflict (company_id, scope, operation, key) do nothing
       returning operation_id, claim_id`,
      [
        scope.companyId,
        request.scope,
        request.operation,
        request.key,
        request.fingerprint,
        operationId,
        claimId,
      ],
    );

    if ((inserted.rowCount ?? 0) === 1) {
      return { status: "acquired", operationId, claimId };
    }

    const selected = await this.#session.query<IdempotencyRow>(
      `select request_fingerprint, status, result_ref, result
         from workorder.idempotency_keys
        where company_id = $1 and scope = $2 and operation = $3 and key = $4
        for update`,
      [scope.companyId, request.scope, request.operation, request.key],
    );
    const row = selected.rows[0];
    if (row === undefined) {
      throw WorkOrderPostgresError.invalidStoredValue(
        "idempotency key",
        "the row disappeared after a conflicting insert",
      );
    }

    if (row.request_fingerprint !== request.fingerprint) {
      throw IdempotencyError.keyConflict(request.operation);
    }
    if (row.status === "completed") {
      return { status: "replayed", resultRef: row.result_ref, result: row.result };
    }
    if (row.status === "in_progress") {
      throw IdempotencyError.inProgress(request.operation);
    }
    throw WorkOrderPostgresError.invalidStoredValue("idempotency status", row.status);
  }

  async complete(request: IdempotencyCompleteRequest): Promise<boolean> {
    const scope = this.#session.requireScope();
    const serialized = request.result === undefined ? null : JSON.stringify(request.result);
    const { rowCount } = await this.#session.query(
      `update workorder.idempotency_keys
          set status = 'completed',
              result_ref = $5,
              result = $6::jsonb,
              completed_at = now()
        where company_id = $1 and scope = $2 and operation = $3 and key = $4
          and claim_id::text = $7 and status = 'in_progress'`,
      [
        scope.companyId,
        request.scope,
        request.operation,
        request.key,
        request.resultRef ?? null,
        serialized,
        request.claimId,
      ],
    );
    return (rowCount ?? 0) === 1;
  }
}
