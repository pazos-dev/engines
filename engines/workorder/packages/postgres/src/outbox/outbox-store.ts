/** Escritura y lectura del outbox del productor (docs/outbox-inbox.md). */
import { OutboxError } from "@pazos-dev/workorder-core";
import type {
  Clock,
  OutboxMessage,
  OutboxMessageStatus,
  OutboxPayload,
  OutboxStore,
  StoredOutboxMessage,
} from "@pazos-dev/workorder-core";

import { encodeInstant, epochMs } from "../orders/values.js";
import type { PgSession } from "../pg/index.js";

const REQUIRED_TEXT_FIELDS = [
  "producer",
  "messageId",
  "topic",
  "aggregateId",
  "idempotencyKey",
] as const;

export class PgOutboxStore implements OutboxStore {
  readonly #session: PgSession;
  readonly #clock: Clock;

  constructor(session: PgSession, clock: Clock) {
    this.#session = session;
    this.#clock = clock;
  }

  /** El mensaje queda en la transaccion del hecho; un duplicado falla sin abortarla. */
  async enqueue(message: OutboxMessage): Promise<void> {
    const { companyId } = this.#session.requireScope();
    const payload = validateMessage(message, companyId);
    const inserted = await this.#session.query(
      `insert into workorder.outbox_message
         (company_id, producer, id, topic, aggregate_id, payload, idempotency_key, created_at,
          updated_at)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $8)
       on conflict do nothing`,
      [
        companyId,
        message.producer,
        message.messageId,
        message.topic,
        message.aggregateId,
        JSON.stringify(payload),
        message.idempotencyKey,
        encodeInstant(this.#clock.now()),
      ],
    );
    if (inserted.rowCount !== 1) {
      throw OutboxError.duplicateMessage(message.topic, message.idempotencyKey);
    }
  }
}

interface MessageRow {
  readonly producer: string;
  readonly id: string;
  readonly company_id: string;
  readonly topic: string;
  readonly aggregate_id: string;
  readonly idempotency_key: string;
  readonly payload: OutboxPayload & { readonly payloadVersion: number };
  readonly status: OutboxMessageStatus;
  readonly created_ms: string;
  readonly updated_ms: string;
}

/** Los mensajes confirmados de la empresa activa, en orden de registro. */
export async function selectOutboxMessages(session: PgSession): Promise<StoredOutboxMessage[]> {
  const { companyId } = session.requireScope();
  const { rows } = await session.query<MessageRow>(
    `select producer, id, company_id, topic, aggregate_id, idempotency_key, payload, status,
            ${epochMs("created_at")} as created_ms, ${epochMs("updated_at")} as updated_ms
       from workorder.outbox_message
      where company_id = $1
      order by seq`,
    [companyId],
  );
  return rows.map((row) =>
    Object.freeze({
      producer: row.producer,
      messageId: row.id,
      topic: row.topic,
      companyId: row.company_id,
      aggregateId: row.aggregate_id,
      idempotencyKey: row.idempotency_key,
      payloadVersion: row.payload.payloadVersion,
      payload: Object.freeze(row.payload),
      status: row.status,
      createdAt: new Date(Number(row.created_ms)),
      updatedAt: new Date(Number(row.updated_ms)),
    }),
  );
}

/** El mismo contrato del sobre que aplica el adaptador en memoria. */
function validateMessage(message: OutboxMessage, companyId: string): OutboxPayload {
  if (message.companyId !== companyId) {
    throw OutboxError.invalidRequest("companyId must match the authorized company");
  }
  for (const field of REQUIRED_TEXT_FIELDS) {
    const value = message[field];
    if (typeof value !== "string" || value === "") {
      throw OutboxError.invalidRequest(`${field} must be a non-empty string`);
    }
  }
  const { payloadVersion } = message;
  if (!Number.isSafeInteger(payloadVersion) || payloadVersion <= 0) {
    throw OutboxError.invalidPayload("payloadVersion must be a positive integer");
  }
  const payload = serializedPayload(message.payload);
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw OutboxError.invalidPayload("payload must be a JSON object");
  }
  if (payload["payloadVersion"] !== payloadVersion) {
    throw OutboxError.invalidPayload("payload.payloadVersion must match the message");
  }
  return payload;
}

/** Lo que de verdad se guarda: un `toJSON` puede cambiar o anular el objeto recibido. */
function serializedPayload(value: unknown): OutboxPayload {
  try {
    return JSON.parse(JSON.stringify(value)) as OutboxPayload;
  } catch {
    throw OutboxError.invalidPayload("payload must be serializable as JSON");
  }
}
