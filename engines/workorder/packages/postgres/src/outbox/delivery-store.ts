/**
 * Reparto, reclamo y reintento de entregas para el coordinador del host (docs/outbox-inbox.md,
 * secciones 2 y 3). Cada llamada es una transaccion acotada a la empresa del mensaje. Los leases y
 * reintentos usan el reloj de la base, que comparten todos los workers.
 */
import { CompanyScope, OutboxError } from "@pazos-dev/workorder-core";
import type { OutboxMessage, OutboxPayload } from "@pazos-dev/workorder-core";

import { epochMs } from "../orders/values.js";
import type { PgSession } from "../pg/index.js";
import { requireInteger, requireText } from "./validation.js";

export interface OutboxRouteRequest {
  /** Enrutamiento vigente del host: topic a consumidores. */
  readonly routes: Readonly<Record<string, readonly string[]>>;
  readonly limit: number;
}

export interface OutboxClaimRequest {
  readonly consumer: string;
  readonly worker: string;
  readonly limit: number;
  readonly leaseMs: number;
  readonly maxAttempts: number;
}

export interface OutboxMessageRef {
  readonly producer: string;
  readonly messageId: string;
}

export interface OutboxDeliveryRef extends OutboxMessageRef {
  readonly consumer: string;
  readonly claimId: string;
}

export interface OutboxFailRequest extends OutboxDeliveryRef {
  readonly error: string;
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
}

export type ClaimedOutboxDelivery = OutboxMessage & {
  readonly consumer: string;
  readonly claimId: string;
  readonly attempts: number;
  readonly lockedUntil: Date;
};

export interface OutboxFailureOutcome {
  readonly status: "pending" | "failed";
  readonly attempts: number;
  readonly availableAt: Date;
  readonly lastError: string;
}

const EXPIRED = "lease expired after maximum attempts";
const EXHAUSTED = "maximum attempts reached";
const RELEASE = "claim_id = null, locked_by = null, locked_until = null, updated_at = now()";
/** La entrega que el `claimId` vigente todavia posee. */
const OWNED = `company_id = $1 and producer = $2 and message_id = $3 and consumer = $4
  and claim_id::text = $5 and status = 'processing'`;

export class PgOutboxDeliveryStore {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  /**
   * Crea una entrega por consumidor para los mensajes aun sin repartir de los topics enrutados y
   * devuelve cuantos repartio. Un mensaje ya repartido conserva sus consumidores.
   */
  async route(scope: CompanyScope, { routes, limit }: OutboxRouteRequest): Promise<number> {
    const max = requireInteger(limit, "limit");
    const table = new Map(
      Object.entries(routes).map(([topic, consumers]) => {
        if (!Array.isArray(consumers) || consumers.length === 0) {
          throw OutboxError.invalidRequest(`topic ${topic} needs at least one consumer`);
        }
        return [topic, consumers.map((consumer) => requireText(consumer, "consumer"))];
      }),
    );
    return this.#run(scope, async (companyId) => {
      const { rows } = await this.#session.query<{ producer: string; id: string; topic: string }>(
        `select producer, id, topic from workorder.outbox_message m
          where company_id = $1 and status = 'pending' and topic = any($2::text[])
            and not exists (select 1 from workorder.outbox_delivery d
              where d.company_id = m.company_id and d.producer = m.producer
                and d.message_id = m.id)
          order by seq
          limit $3
          for update skip locked`,
        [companyId, [...table.keys()], max],
      );
      for (const { producer, id, topic } of rows) {
        await this.#session.query(
          `insert into workorder.outbox_delivery (company_id, producer, message_id, consumer)
           select $1, $2, $3, unnest($4::text[])
           on conflict do nothing`,
          [companyId, producer, id, table.get(topic)],
        );
        await this.#summarize(companyId, { producer, messageId: id });
      }
      return rows.length;
    });
  }

  /** Cada reclamo consume un intento; las entregas que ya agotaron el maximo pasan a `failed`. */
  async claim(
    scope: CompanyScope,
    request: OutboxClaimRequest,
  ): Promise<readonly ClaimedOutboxDelivery[]> {
    const consumer = requireText(request.consumer, "consumer");
    const worker = requireText(request.worker, "worker");
    const limit = requireInteger(request.limit, "limit");
    const leaseMs = requireInteger(request.leaseMs, "leaseMs");
    const maxAttempts = requireInteger(request.maxAttempts, "maxAttempts");
    const available = `company_id = $1 and consumer = $2
      and (status = 'pending' or (status = 'processing' and locked_until <= now()))`;

    return this.#run(scope, async (companyId) => {
      const exhausted = await this.#session.query<{ producer: string; message_id: string }>(
        `update workorder.outbox_delivery
            set last_error = coalesce(last_error,
                  case when status = 'processing' then '${EXPIRED}' else '${EXHAUSTED}' end),
                status = 'failed', ${RELEASE}
          where (company_id, producer, message_id, consumer) in (
            select company_id, producer, message_id, consumer from workorder.outbox_delivery
             where ${available} and attempts >= $3
             order by available_at
             limit $4
             for update skip locked)
          returning producer, message_id`,
        [companyId, consumer, maxAttempts, limit],
      );
      const { rows } = await this.#session.query<{
        producer: string;
        message_id: string;
        claim_id: string;
        attempts: number;
        locked_ms: string;
        topic: string;
        aggregate_id: string;
        idempotency_key: string;
        payload: OutboxPayload & { readonly payloadVersion: number };
      }>(
        `with claimed as (
           update workorder.outbox_delivery
              set status = 'processing', claim_id = gen_random_uuid(), locked_by = $5,
                  locked_until = now() + ($6::bigint * interval '1 millisecond'),
                  attempts = attempts + 1, updated_at = now()
            where (company_id, producer, message_id, consumer) in (
              select company_id, producer, message_id, consumer from workorder.outbox_delivery
               where ${available} and attempts < $3 and available_at <= now()
               order by available_at, created_at, message_id
               limit $4
               for update skip locked)
            returning *
         )
         select c.producer, c.message_id, c.claim_id, c.attempts,
                ${epochMs("c.locked_until")} as locked_ms,
                m.topic, m.aggregate_id, m.idempotency_key, m.payload
           from claimed c
           join workorder.outbox_message m on m.company_id = c.company_id
            and m.producer = c.producer and m.id = c.message_id
          order by c.available_at, m.seq`,
        [companyId, consumer, maxAttempts, limit, worker, leaseMs],
      );
      // Orden fijo de bloqueo de los padres, para que dos reclamos no se crucen.
      const touched = [...exhausted.rows, ...rows]
        .map((row) => JSON.stringify([row.producer, row.message_id]))
        .toSorted();
      for (const key of new Set(touched)) {
        const [producer, messageId] = JSON.parse(key) as [string, string];
        await this.#summarize(companyId, { producer, messageId });
      }
      return rows.map((row) => ({
        producer: row.producer,
        messageId: row.message_id,
        topic: row.topic,
        companyId,
        aggregateId: row.aggregate_id,
        idempotencyKey: row.idempotency_key,
        payloadVersion: row.payload.payloadVersion,
        payload: row.payload,
        consumer,
        claimId: row.claim_id,
        attempts: row.attempts,
        lockedUntil: new Date(Number(row.locked_ms)),
      }));
    });
  }

  /** null si la reclamacion ya no es de quien pregunta: no debe aplicar mas efectos. */
  async renewLease(
    scope: CompanyScope,
    request: OutboxDeliveryRef & { readonly leaseMs: number },
  ): Promise<Date | null> {
    const ref = requireRef(request);
    const leaseMs = requireInteger(request.leaseMs, "leaseMs");
    return this.#run(scope, async (companyId) => {
      const { rows } = await this.#session.query<{ locked_ms: string }>(
        `update workorder.outbox_delivery
            set locked_until = now() + ($6::bigint * interval '1 millisecond'), updated_at = now()
          where ${OWNED}
          returning ${epochMs("locked_until")} as locked_ms`,
        [companyId, ...ref.values, leaseMs],
      );
      return rows[0] === undefined ? null : new Date(Number(rows[0].locked_ms));
    });
  }

  async markDone(scope: CompanyScope, request: OutboxDeliveryRef): Promise<boolean> {
    const ref = requireRef(request);
    return this.#run(scope, async (companyId) => {
      const { rowCount } = await this.#session.query(
        `update workorder.outbox_delivery
            set status = 'done', last_error = null, ${RELEASE}
          where ${OWNED}`,
        [companyId, ...ref.values],
      );
      if (rowCount !== 1) return false;
      await this.#summarize(companyId, ref);
      return true;
    });
  }

  /** Vuelve a `pending` con backoff exponencial, o a `failed` si agoto los intentos. */
  async markFailed(
    scope: CompanyScope,
    request: OutboxFailRequest,
  ): Promise<OutboxFailureOutcome | null> {
    const ref = requireRef(request);
    const error = requireText(request.error, "error");
    const maxAttempts = requireInteger(request.maxAttempts, "maxAttempts");
    const baseDelayMs = requireInteger(request.baseDelayMs, "baseDelayMs", 0);
    const maxDelayMs = requireInteger(request.maxDelayMs, "maxDelayMs", baseDelayMs);
    return this.#run(scope, async (companyId) => {
      const { rows } = await this.#session.query<{
        status: OutboxFailureOutcome["status"];
        attempts: number;
        available_ms: string;
      }>(
        `update workorder.outbox_delivery
            set status = case when attempts >= $7 then 'failed' else 'pending' end,
                available_at = case when attempts >= $7 then available_at
                  else now() + make_interval(secs => least(
                    $8::double precision * power(2, least(greatest(attempts - 1, 0), 62)),
                    $9::double precision) / 1000) end,
                last_error = $6, ${RELEASE}
          where ${OWNED}
          returning status, attempts, ${epochMs("available_at")} as available_ms`,
        [companyId, ...ref.values, error, maxAttempts, baseDelayMs, maxDelayMs],
      );
      const [row] = rows;
      if (row === undefined) return null;
      await this.#summarize(companyId, ref);
      return {
        status: row.status,
        attempts: row.attempts,
        availableAt: new Date(Number(row.available_ms)),
        lastError: error,
      };
    });
  }

  /** Unico camino de vuelta desde `failed`, explicito; sin `consumer`, todas las del mensaje. */
  async requeue(
    scope: CompanyScope,
    request: OutboxMessageRef & { readonly consumer?: string },
  ): Promise<number> {
    const producer = requireText(request.producer, "producer");
    const messageId = requireText(request.messageId, "messageId");
    const consumer =
      request.consumer === undefined ? null : requireText(request.consumer, "consumer");
    return this.#run(scope, async (companyId) => {
      const { rowCount } = await this.#session.query(
        `update workorder.outbox_delivery
            set status = 'pending', attempts = 0, available_at = now(), last_error = null,
                ${RELEASE}
          where company_id = $1 and producer = $2 and message_id = $3 and status = 'failed'
            and ($4::text is null or consumer = $4)`,
        [companyId, producer, messageId, consumer],
      );
      if (rowCount) await this.#summarize(companyId, { producer, messageId });
      return rowCount ?? 0;
    });
  }

  #run<T>(scope: CompanyScope, work: (companyId: string) => Promise<T>): Promise<T> {
    const resolved = CompanyScope.from(scope);
    return this.#session.transaction(resolved, () => work(resolved.companyId));
  }

  /** Resumen del padre desde sus entregas, con la fila padre bloqueada (seccion 2.1). */
  async #summarize(companyId: string, { producer, messageId }: OutboxMessageRef): Promise<void> {
    const key = [companyId, producer, messageId];
    await this.#session.query(
      `select 1 from workorder.outbox_message
        where company_id = $1 and producer = $2 and id = $3 for update`,
      key,
    );
    await this.#session.query(
      `update workorder.outbox_message
          set updated_at = now(), status = (
            select case
              when count(*) = 0 then 'pending'
              when bool_and(status = 'done') then 'done'
              when bool_and(status in ('done', 'failed')) then 'failed'
              else 'processing' end
              from workorder.outbox_delivery
             where company_id = $1 and producer = $2 and message_id = $3)
        where company_id = $1 and producer = $2 and id = $3`,
      key,
    );
  }
}

function requireRef(ref: OutboxDeliveryRef) {
  const producer = requireText(ref.producer, "producer");
  const messageId = requireText(ref.messageId, "messageId");
  const consumer = requireText(ref.consumer, "consumer");
  const claimId = requireText(ref.claimId, "claimId");
  return { producer, messageId, values: [producer, messageId, consumer, claimId] };
}
