import type { ClaimedOutboxDelivery } from "@pazos-dev/warranty-core/internal";
import type { PoolClient } from "pg";

import { OUTBOX_PRODUCER, payloadFromRow } from "./validation.js";

export interface StaleRow {
  readonly message_id: string;
}

export interface ClaimRow {
  readonly company_id: string;
  readonly producer: string;
  readonly message_id: string;
  readonly consumer: string;
  readonly claim_id: string;
  readonly attempts: number;
  readonly locked_until: Date;
  readonly topic: string;
  readonly aggregate_id: string;
  readonly idempotency_key: string;
  readonly payload: unknown;
}

interface SummaryRow {
  readonly total: number;
  readonly done: number;
  readonly failed: number;
  readonly finished: number;
}

export function toClaimedDelivery(row: ClaimRow): ClaimedOutboxDelivery {
  return {
    producer: row.producer,
    companyId: row.company_id,
    messageId: row.message_id,
    consumer: row.consumer,
    topic: row.topic,
    aggregateId: row.aggregate_id,
    idempotencyKey: row.idempotency_key,
    payload: payloadFromRow(row.payload),
    claimId: row.claim_id,
    attempts: row.attempts,
    lockedUntil: row.locked_until,
  };
}

/**
 * Recalcula el estado resumen del mensaje padre desde sus entregas, bloqueando la fila padre en la
 * misma transaccion. Los ids se procesan ordenados para no cruzar bloqueos entre mensajes.
 */
export async function recalculateOutboxMessages(
  client: PoolClient,
  companyId: string,
  messageIds: readonly string[],
): Promise<void> {
  for (const messageId of [...new Set(messageIds)].toSorted()) {
    const locked = await client.query(
      `select id from warranty.outbox_message
        where company_id = $1 and producer = $2 and id = $3
        for update`,
      [companyId, OUTBOX_PRODUCER, messageId],
    );
    if ((locked.rowCount ?? 0) !== 1) {
      continue;
    }

    const { rows } = await client.query<SummaryRow>(
      `select count(*)::int as total,
              count(*) filter (where status = 'done')::int as done,
              count(*) filter (where status = 'failed')::int as failed,
              count(*) filter (where status in ('done', 'failed'))::int as finished
         from warranty.outbox_delivery
        where company_id = $1 and producer = $2 and message_id = $3`,
      [companyId, OUTBOX_PRODUCER, messageId],
    );
    const summary = rows[0];
    if (summary === undefined) {
      continue;
    }

    const status =
      summary.total === 0
        ? "pending"
        : summary.done === summary.total
          ? "done"
          : summary.finished === summary.total && summary.failed > 0
            ? "failed"
            : "processing";

    await client.query(
      `update warranty.outbox_message
          set status = $4, updated_at = now()
        where company_id = $1 and producer = $2 and id = $3`,
      [companyId, OUTBOX_PRODUCER, messageId, status],
    );
  }
}
