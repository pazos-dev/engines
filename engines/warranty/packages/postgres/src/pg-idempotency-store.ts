import { randomUUID } from "node:crypto";
import {
  IdempotencyError,
  type IdempotencyClaimRequest,
  type IdempotencyClaimResult,
  type IdempotencyCompleteRequest,
  type IdempotencyStore,
} from "@pazos-dev/warranty-core/internal";
import type { PoolClient } from "pg";

import { WarrantyPostgresError } from "./errors.js";
import type { PgSession } from "./pg-session.js";

interface IdempotencyRow {
  readonly request_fingerprint: string;
  readonly status: string;
  readonly result_ref: string | null;
  readonly result: unknown;
}

export function createPgIdempotencyStore(session: PgSession, companyId: string): IdempotencyStore {
  return {
    async claim(request: IdempotencyClaimRequest): Promise<IdempotencyClaimResult> {
      return session.withCompany(async (client) => {
        const operationId = randomUUID();
        const claimId = randomUUID();
        const inserted = await client.query(
          `insert into warranty.idempotency_keys
             (company_id, scope, operation, key, request_fingerprint, status, operation_id,
              claim_id, claimed_at)
           values ($1, $2, $3, $4, $5, 'in_progress', $6::uuid, $7::uuid, now())
           on conflict (company_id, scope, operation, key) do nothing`,
          [
            companyId,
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
        const selected = await client.query<IdempotencyRow>(
          `select request_fingerprint, status, result_ref, result
             from warranty.idempotency_keys
            where scope = $1 and operation = $2 and key = $3
            for update`,
          [request.scope, request.operation, request.key],
        );
        const row = selected.rows[0];
        if (row === undefined) {
          throw WarrantyPostgresError.invalidRow(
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
        throw WarrantyPostgresError.invalidRow(`unexpected idempotency status ${row.status}`);
      });
    },
    async complete(request: IdempotencyCompleteRequest): Promise<boolean> {
      return session.withCompany(async (client) => {
        const serialized = request.result === undefined ? null : JSON.stringify(request.result);
        const written = await completeKey(client, companyId, request, serialized);
        return (written.rowCount ?? 0) === 1;
      });
    },
  };
}

function completeKey(
  client: PoolClient,
  companyId: string,
  request: IdempotencyCompleteRequest,
  serialized: string | null,
) {
  return client.query(
    `update warranty.idempotency_keys
        set status = 'completed',
            result_ref = $5,
            result = $6::jsonb,
            completed_at = now()
      where company_id = $1 and scope = $2 and operation = $3 and key = $4
        and claim_id = $7::uuid and status = 'in_progress'`,
    [
      companyId,
      request.scope,
      request.operation,
      request.key,
      request.resultRef ?? null,
      serialized,
      request.claimId,
    ],
  );
}
