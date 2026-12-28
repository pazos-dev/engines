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
} from "@pazos-dev/warranty-core/internal";

import { WarrantyPostgresError } from "../errors.js";
import type { PgSession } from "../pg-session.js";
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
 * Outbox transaccional sobre `warranty.outbox_message` y `warranty.outbox_delivery`.
 *
 * El reclamo usa `FOR UPDATE SKIP LOCKED` y asigna un `claim_id` nuevo con lease; las transiciones
 * son condicionales al `claim_id` y al estado `processing`. Cada cambio de entrega recalcula el
 * resumen derivado de la fila padre bloqueandola en la misma transaccion.
 */
export class PgOutboxStore implements OutboxStore {
  readonly #session: PgSession;
  readonly #companyId: string;

  constructor(session: PgSession, companyId: string) {
    this.#session = session;
    this.#companyId = companyId;
  }

  async enqueue(request: OutboxMessageRequest): Promise<void> {
    const id = requireText(request.id, "id");
    const topic = requireText(request.topic, "topic");
    const aggregateId = requireText(request.aggregateId, "aggregateId");
    const idempotencyKey = requireText(request.idempotencyKey, "idempotencyKey");
    const payload = validatePayload(request.payload);

    try {
      await this.#session.withCompany(async (client) => {
        await client.query(
          `insert into warranty.outbox_message
             (company_id, producer, id, topic, aggregate_id, payload, idempotency_key, status)
           values ($1, $2, $3, $4, $5, $6::jsonb, $7, 'pending')`,
          [
            this.#companyId,
            OUTBOX_PRODUCER,
            id,
            topic,
            aggregateId,
            JSON.stringify(payload),
            idempotencyKey,
          ],
        );
      });
    } catch (error) {
      if (errorCode(error) === "23505") {
        throw OutboxError.duplicateMessage(topic, idempotencyKey);
      }
      throw error;
    }
  }

  async addDelivery(request: OutboxDeliveryRequest): Promise<void> {
    const messageId = requireText(request.messageId, "messageId");
    const consumer = requireText(request.consumer, "consumer");

    await this.#session.withCompany(async (client) => {
      // Bloquear el padre antes de insertar evita deadlock entre dos tx que agregan
      // consumidores distintos al mismo mensaje (KEY SHARE vs FOR UPDATE).
      const locked = await client.query(
        `select id from warranty.outbox_message
          where company_id = $1 and producer = $2 and id = $3
          for update`,
        [this.#companyId, OUTBOX_PRODUCER, messageId],
      );
      if ((locked.rowCount ?? 0) !== 1) {
        throw OutboxError.messageNotFound(messageId);
      }

      await client.query(
        `insert into warranty.outbox_delivery (company_id, producer, message_id, consumer)
         values ($1, $2, $3, $4)
         on conflict (company_id, producer, message_id, consumer) do nothing`,
        [this.#companyId, OUTBOX_PRODUCER, messageId, consumer],
      );

      await recalculateOutboxMessages(client, this.#companyId, [messageId]);
    });
  }

  async claim(request: OutboxClaimRequest): Promise<readonly ClaimedOutboxDelivery[]> {
    const consumer = requireText(request.consumer, "consumer");
    const worker = requireText(request.worker, "worker");
    const limit = requirePositiveInteger(request.limit, "limit");
    const leaseMs = requirePositiveInteger(request.leaseMs, "leaseMs");
    const maxAttempts = requirePositiveInteger(request.maxAttempts, "maxAttempts");

    return this.#session.withCompany(async (client) => {
      const stale = await client.query<StaleRow>(
        `with stale as (
           select company_id, producer, message_id, consumer,
                  status as stale_status, last_error as stale_last_error
             from warranty.outbox_delivery
            where company_id = $1 and producer = $2 and consumer = $3
              and attempts >= $4
              and (
                status = 'pending'
                or (status = 'processing' and locked_until <= now())
              )
            order by available_at asc, created_at asc, message_id asc, consumer asc
            limit $5
            for update skip locked
         )
         update warranty.outbox_delivery d
            set status = 'failed',
                claim_id = null,
                locked_by = null,
                locked_until = null,
                last_error = coalesce(
                  stale.stale_last_error,
                  case
                    when stale.stale_status = 'processing'
                      then 'lease expired after maximum attempts'
                    else 'maximum attempts reached'
                  end
                ),
                updated_at = now()
           from stale
          where d.company_id = stale.company_id
            and d.producer = stale.producer
            and d.message_id = stale.message_id
            and d.consumer = stale.consumer
         returning d.message_id`,
        [this.#companyId, OUTBOX_PRODUCER, consumer, maxAttempts, limit],
      );

      const { rows } = await client.query<ClaimRow>(
        `with target as (
           select company_id, producer, message_id, consumer
             from warranty.outbox_delivery
            where company_id = $1 and producer = $2 and consumer = $3
              and available_at <= now()
              and attempts < $4
              and (status = 'pending' or (status = 'processing' and locked_until <= now()))
            order by available_at asc, created_at asc, message_id asc, consumer asc
            limit $5
            for update skip locked
         ),
         claimed as (
           update warranty.outbox_delivery d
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
           join warranty.outbox_message m
             on m.company_id = c.company_id
            and m.producer = c.producer
            and m.id = c.message_id
          order by c.message_id asc, c.consumer asc`,
        [this.#companyId, OUTBOX_PRODUCER, consumer, maxAttempts, limit, worker, leaseMs],
      );

      const claimed = rows.map(toClaimedDelivery);
      await recalculateOutboxMessages(client, this.#companyId, [
        ...stale.rows.map((row) => row.message_id),
        ...claimed.map((delivery) => delivery.messageId),
      ]);

      return claimed;
    });
  }

  async renewLease(request: OutboxRenewLeaseRequest): Promise<Date | null> {
    const messageId = requireText(request.messageId, "messageId");
    const consumer = requireText(request.consumer, "consumer");
    const claimId = requireText(request.claimId, "claimId");
    const leaseMs = requirePositiveInteger(request.leaseMs, "leaseMs");

    return this.#session.withCompany(async (client) => {
      const { rows } = await client.query<{ locked_until: Date }>(
        `update warranty.outbox_delivery
            set locked_until = now() + ($6::bigint * interval '1 millisecond'),
                updated_at = now()
          where company_id = $1 and producer = $2 and message_id = $3 and consumer = $4
            and claim_id::text = $5 and status = 'processing'
          returning locked_until`,
        [this.#companyId, OUTBOX_PRODUCER, messageId, consumer, claimId, leaseMs],
      );

      return rows[0]?.locked_until ?? null;
    });
  }

  async markDone(request: OutboxDeliveryRef): Promise<boolean> {
    const messageId = requireText(request.messageId, "messageId");
    const consumer = requireText(request.consumer, "consumer");
    const claimId = requireText(request.claimId, "claimId");

    return this.#session.withCompany(async (client) => {
      const { rowCount } = await client.query(
        `update warranty.outbox_delivery
            set status = 'done',
                claim_id = null,
                locked_by = null,
                locked_until = null,
                last_error = null,
                updated_at = now()
          where company_id = $1 and producer = $2 and message_id = $3 and consumer = $4
            and claim_id::text = $5 and status = 'processing'`,
        [this.#companyId, OUTBOX_PRODUCER, messageId, consumer, claimId],
      );

      if ((rowCount ?? 0) !== 1) {
        return false;
      }

      await recalculateOutboxMessages(client, this.#companyId, [messageId]);
      return true;
    });
  }

  async markFailed(request: OutboxFailRequest): Promise<OutboxFailureOutcome | null> {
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

    return this.#session.withCompany(async (client) => {
      const { rows } = await client.query<FailureRow>(
        `update warranty.outbox_delivery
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
          this.#companyId,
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
        throw WarrantyPostgresError.invalidRow(`unexpected outbox status ${row.status}`);
      }

      await recalculateOutboxMessages(client, this.#companyId, [messageId]);
      return {
        status: row.status,
        attempts: row.attempts,
        availableAt: row.available_at,
        lastError: row.last_error,
      };
    });
  }

  async requeue(request: OutboxRequeueRequest): Promise<number> {
    const messageId = requireText(request.messageId, "messageId");
    const consumer =
      request.consumer === undefined ? null : requireText(request.consumer, "consumer");

    return this.#session.withCompany(async (client) => {
      const { rows } = await client.query<{ message_id: string }>(
        `update warranty.outbox_delivery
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
        [this.#companyId, OUTBOX_PRODUCER, messageId, consumer],
      );

      if (rows.length > 0) {
        await recalculateOutboxMessages(client, this.#companyId, [messageId]);
      }

      return rows.length;
    });
  }
}
