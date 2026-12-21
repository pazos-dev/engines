import {
  OutboxError,
  type ClaimedOutboxDelivery,
  type OutboxClaimRequest,
  type OutboxDeliveryRef,
  type OutboxDeliveryRequest,
  type OutboxFailRequest,
  type OutboxFailureOutcome,
  type OutboxMessageRequest,
  type OutboxRenewLeaseRequest,
  type OutboxRequeueRequest,
  type OutboxStore,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";
import {
  recalculateOutboxMessages,
  toClaimedDelivery,
  type ClaimRow,
  type StaleRow,
} from "./outbox-rows.js";
import {
  OUTBOX_PRODUCER,
  errorCode,
  requireNonNegativeInteger,
  requirePositiveInteger,
  requireString,
  requireText,
  validatePayload,
} from "./validation.js";

interface FailureRow {
  readonly status: string;
  readonly attempts: number;
  readonly available_at: Date;
  readonly last_error: string | null;
}

/**
 * Outbox transaccional sobre `billing.outbox_message` y `billing.outbox_delivery`.
 *
 * El reclamo usa `FOR UPDATE SKIP LOCKED` y asigna un `claim_id` nuevo con lease; las transiciones
 * son condicionales al `claim_id` y al estado `processing`. Cada cambio de entrega recalcula el
 * resumen derivado de la fila padre bloqueandola en la misma transaccion.
 */
export class PgOutboxStore implements OutboxStore {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async enqueue(request: OutboxMessageRequest): Promise<void> {
    const scope = this.#session.requireScope();
    const id = requireText(request.id, "id");
    const topic = requireText(request.topic, "topic");
    const aggregateId = requireText(request.aggregateId, "aggregateId");
    const idempotencyKey = requireText(request.idempotencyKey, "idempotencyKey");
    const payload = validatePayload(request.payload);

    try {
      await this.#session.query(
        `insert into billing.outbox_message
           (company_id, producer, id, topic, aggregate_id, payload, idempotency_key, status)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7, 'pending')`,
        [
          scope.companyId,
          OUTBOX_PRODUCER,
          id,
          topic,
          aggregateId,
          JSON.stringify(payload),
          idempotencyKey,
        ],
      );
    } catch (error) {
      if (errorCode(error) === "23505") {
        throw OutboxError.duplicateMessage(topic, idempotencyKey);
      }
      throw error;
    }
  }

  async addDelivery(request: OutboxDeliveryRequest): Promise<void> {
    const scope = this.#session.requireScope();
    const messageId = requireText(request.messageId, "messageId");
    const consumer = requireText(request.consumer, "consumer");

    try {
      await this.#session.query(
        `insert into billing.outbox_delivery (company_id, producer, message_id, consumer)
         values ($1, $2, $3, $4)
         on conflict (company_id, producer, message_id, consumer) do nothing`,
        [scope.companyId, OUTBOX_PRODUCER, messageId, consumer],
      );
    } catch (error) {
      if (errorCode(error) === "23503") {
        throw OutboxError.messageNotFound(messageId);
      }
      throw error;
    }

    await recalculateOutboxMessages(this.#session, [messageId]);
  }

  async claim(request: OutboxClaimRequest): Promise<readonly ClaimedOutboxDelivery[]> {
    const scope = this.#session.requireScope();
    const consumer = requireText(request.consumer, "consumer");
    const worker = requireText(request.worker, "worker");
    const limit = requirePositiveInteger(request.limit, "limit");
    const leaseMs = requirePositiveInteger(request.leaseMs, "leaseMs");
    const maxAttempts = requirePositiveInteger(request.maxAttempts, "maxAttempts");

    const stale = await this.#session.query<StaleRow>(
      `update billing.outbox_delivery
          set status = 'failed',
              claim_id = null,
              locked_by = null,
              locked_until = null,
              last_error = coalesce(last_error, 'lease expired after maximum attempts'),
              updated_at = now()
        where company_id = $1 and producer = $2 and consumer = $3
          and status = 'processing' and locked_until <= now()
          and attempts >= $4
        returning message_id`,
      [scope.companyId, OUTBOX_PRODUCER, consumer, maxAttempts],
    );

    const { rows } = await this.#session.query<ClaimRow>(
      `with target as (
         select company_id, producer, message_id, consumer
           from billing.outbox_delivery
          where company_id = $1 and producer = $2 and consumer = $3
            and available_at <= now()
            and attempts < $4
            and (status = 'pending' or (status = 'processing' and locked_until <= now()))
          order by available_at asc, created_at asc, message_id asc, consumer asc
          limit $5
          for update skip locked
       ),
       claimed as (
         update billing.outbox_delivery d
            set status = 'processing',
                claim_id = gen_random_uuid(),
                locked_by = $6,
                locked_until = now() + ($7::bigint * interval '1 millisecond'),
                attempts = d.attempts + 1,
                updated_at = now()
           from target
          where d.company_id = target.company_id
            and d.producer = target.producer
            and d.message_id = target.message_id
            and d.consumer = target.consumer
         returning d.company_id, d.producer, d.message_id, d.consumer,
                   d.claim_id, d.attempts, d.locked_until
       )
       select c.company_id, c.producer, c.message_id, c.consumer,
              c.claim_id, c.attempts, c.locked_until,
              m.topic, m.aggregate_id, m.idempotency_key, m.payload
         from claimed c
         join billing.outbox_message m
           on m.company_id = c.company_id
          and m.producer = c.producer
          and m.id = c.message_id
        order by c.message_id asc, c.consumer asc`,
      [scope.companyId, OUTBOX_PRODUCER, consumer, maxAttempts, limit, worker, leaseMs],
    );

    const claimed = rows.map(toClaimedDelivery);
    await recalculateOutboxMessages(this.#session, [
      ...stale.rows.map((row) => row.message_id),
      ...claimed.map((delivery) => delivery.messageId),
    ]);

    return claimed;
  }

  async renewLease(request: OutboxRenewLeaseRequest): Promise<Date | null> {
    const scope = this.#session.requireScope();
    const messageId = requireText(request.messageId, "messageId");
    const consumer = requireText(request.consumer, "consumer");
    const claimId = requireText(request.claimId, "claimId");
    const leaseMs = requirePositiveInteger(request.leaseMs, "leaseMs");

    const { rows } = await this.#session.query<{ locked_until: Date }>(
      `update billing.outbox_delivery
          set locked_until = now() + ($6::bigint * interval '1 millisecond'),
              updated_at = now()
        where company_id = $1 and producer = $2 and message_id = $3 and consumer = $4
          and claim_id::text = $5 and status = 'processing'
        returning locked_until`,
      [scope.companyId, OUTBOX_PRODUCER, messageId, consumer, claimId, leaseMs],
    );

    return rows[0]?.locked_until ?? null;
  }

  async markDone(request: OutboxDeliveryRef): Promise<boolean> {
    const scope = this.#session.requireScope();
    const messageId = requireText(request.messageId, "messageId");
    const consumer = requireText(request.consumer, "consumer");
    const claimId = requireText(request.claimId, "claimId");

    const { rowCount } = await this.#session.query(
      `update billing.outbox_delivery
          set status = 'done',
              claim_id = null,
              locked_by = null,
              locked_until = null,
              last_error = null,
              updated_at = now()
        where company_id = $1 and producer = $2 and message_id = $3 and consumer = $4
          and claim_id::text = $5 and status = 'processing'`,
      [scope.companyId, OUTBOX_PRODUCER, messageId, consumer, claimId],
    );

    if ((rowCount ?? 0) !== 1) {
      return false;
    }

    await recalculateOutboxMessages(this.#session, [messageId]);
    return true;
  }

  async markFailed(request: OutboxFailRequest): Promise<OutboxFailureOutcome | null> {
    const scope = this.#session.requireScope();
    const messageId = requireText(request.messageId, "messageId");
    const consumer = requireText(request.consumer, "consumer");
    const claimId = requireText(request.claimId, "claimId");
    const error = requireString(request.error, "error");
    const maxAttempts = requirePositiveInteger(request.maxAttempts, "maxAttempts");
    const baseDelayMs = requireNonNegativeInteger(request.baseDelayMs, "baseDelayMs");
    const maxDelayMs = requireNonNegativeInteger(request.maxDelayMs, "maxDelayMs");
    if (maxDelayMs < baseDelayMs) {
      throw OutboxError.invalidRequest("maxDelayMs must be at least baseDelayMs");
    }

    const { rows } = await this.#session.query<FailureRow>(
      `update billing.outbox_delivery
          set status = case when attempts >= $6 then 'failed' else 'pending' end,
              available_at = case
                when attempts >= $6 then available_at
                else now() + make_interval(secs => least(
                  $7::double precision * power(2, greatest(attempts - 1, 0)),
                  $8::double precision
                ) / 1000)
              end,
              last_error = $5,
              claim_id = null,
              locked_by = null,
              locked_until = null,
              updated_at = now()
        where company_id = $1 and producer = $2 and message_id = $3 and consumer = $4
          and claim_id::text = $9 and status = 'processing'
        returning status, attempts, available_at, last_error`,
      [
        scope.companyId,
        OUTBOX_PRODUCER,
        messageId,
        consumer,
        error,
        maxAttempts,
        baseDelayMs,
        maxDelayMs,
        claimId,
      ],
    );
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    if (row.status !== "pending" && row.status !== "failed") {
      throw BillingPostgresError.invalidRow(`unexpected outbox status ${row.status}`);
    }

    await recalculateOutboxMessages(this.#session, [messageId]);
    return {
      status: row.status,
      attempts: row.attempts,
      availableAt: row.available_at,
      lastError: row.last_error,
    };
  }

  async requeue(request: OutboxRequeueRequest): Promise<number> {
    const scope = this.#session.requireScope();
    const messageId = requireText(request.messageId, "messageId");
    const consumer =
      request.consumer === undefined ? null : requireText(request.consumer, "consumer");

    const { rows } = await this.#session.query<{ message_id: string }>(
      `update billing.outbox_delivery
          set status = 'pending',
              attempts = 0,
              available_at = now(),
              last_error = null,
              claim_id = null,
              locked_by = null,
              locked_until = null,
              updated_at = now()
        where company_id = $1 and producer = $2 and message_id = $3
          and status = 'failed'
          and ($4::text is null or consumer = $4::text)
        returning message_id`,
      [scope.companyId, OUTBOX_PRODUCER, messageId, consumer],
    );

    if (rows.length > 0) {
      await recalculateOutboxMessages(this.#session, [messageId]);
    }

    return rows.length;
  }
}
