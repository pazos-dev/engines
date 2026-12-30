import { randomUUID } from "node:crypto";
import {
  IdempotencyError,
  type IdempotencyClaimRequest,
  type IdempotencyClaimResult,
  type IdempotencyCompleteRequest,
  type IdempotencyStore,
} from "@pazos-dev/valuation-core";

import { ValuationPostgresError } from "./errors.js";
import type { PgTx } from "./pg-transaction.js";

interface IdempotencyRow {
  readonly request_fingerprint: string;
  readonly status: string;
  readonly result_ref: string | null;
  readonly result: unknown;
}

/**
 * Claves idempotentes sobre `valuation.idempotency_keys`.
 *
 * `claim` inserta con `ON CONFLICT DO NOTHING` en la transaccion del efecto; si la clave ya existe,
 * bloquea la fila y resuelve por fingerprint. Un rollback descarta la clave junto con el efecto.
 */
export function createPgIdempotencyStore(tx: PgTx): IdempotencyStore {
  return {
    async claim(request: IdempotencyClaimRequest): Promise<IdempotencyClaimResult> {
      const operationId = randomUUID();
      const claimId = randomUUID();
      const inserted = await tx.client.query(
        `insert into valuation.idempotency_keys
           (company_id, scope, operation, key, request_fingerprint, status, operation_id,
            claim_id, claimed_at)
         values ($1, $2, $3, $4, $5, 'in_progress', $6::uuid, $7::uuid, now())
         on conflict (company_id, scope, operation, key) do nothing`,
        [
          tx.companyId,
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

      const selected = await tx.client.query<IdempotencyRow>(
        `select request_fingerprint, status, result_ref, result
           from valuation.idempotency_keys
          where company_id = $1 and scope = $2 and operation = $3 and key = $4
          for update`,
        [tx.companyId, request.scope, request.operation, request.key],
      );
      const row = selected.rows[0];
      if (row === undefined) {
        throw ValuationPostgresError.invalidRow(
          "idempotency key row disappeared after a conflicting insert",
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
      throw ValuationPostgresError.invalidRow(`unexpected idempotency status ${row.status}`);
    },

    async complete(request: IdempotencyCompleteRequest): Promise<boolean> {
      const serialized = request.result === undefined ? null : JSON.stringify(request.result);
      const { rowCount } = await tx.client.query(
        `update valuation.idempotency_keys
            set status = 'completed',
                result_ref = $5,
                result = $6::jsonb,
                completed_at = now()
          where company_id = $1 and scope = $2 and operation = $3 and key = $4
            and claim_id::text = $7 and status = 'in_progress'`,
        [
          tx.companyId,
          request.scope,
          request.operation,
          request.key,
          request.resultRef ?? null,
          serialized,
          request.claimId,
        ],
      );
      return (rowCount ?? 0) === 1;
    },
  };
}
