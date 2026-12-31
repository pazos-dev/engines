import { OutboxError } from "@pazos-dev/treasury-core";
import type { OutboxMessage, OutboxPayload, OutboxStore } from "@pazos-dev/treasury-core";

import type { PgSession } from "../pg/index.js";
import { errorCode } from "./row-helpers.js";

const REQUIRED_TEXT_FIELDS = [
  "producer",
  "messageId",
  "topic",
  "aggregateId",
  "idempotencyKey",
] as const;

/** Escritura transaccional del outbox sobre `treasury.outbox_message` (DT6). */
export class PgOutboxStore implements OutboxStore {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async enqueue(message: OutboxMessage): Promise<void> {
    const scope = this.#session.requireScope();
    validateMessage(message, scope.companyId);
    try {
      await this.#session.query(
        `insert into treasury.outbox_message
           (company_id, producer, id, topic, aggregate_id, payload, idempotency_key, status)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7, 'pending')`,
        [
          scope.companyId,
          message.producer,
          message.messageId,
          message.topic,
          message.aggregateId,
          JSON.stringify(message.payload),
          message.idempotencyKey,
        ],
      );
    } catch (error) {
      if (errorCode(error) === "23505") {
        throw OutboxError.duplicateMessage(message.topic, message.idempotencyKey);
      }
      throw error;
    }
  }
}

function validateMessage(message: OutboxMessage, companyId: string): void {
  if (message.companyId !== companyId) {
    throw OutboxError.invalidRequest("message companyId must match the authorized company");
  }
  for (const field of REQUIRED_TEXT_FIELDS) {
    const value = message[field];
    if (typeof value !== "string" || value.length === 0) {
      throw OutboxError.invalidRequest(`${field} must be a non-empty string`);
    }
  }
  if (!Number.isSafeInteger(message.payloadVersion) || message.payloadVersion <= 0) {
    throw OutboxError.invalidPayload("message payloadVersion must be a positive integer");
  }
  const payload: unknown = message.payload;
  if (!isRecord(payload)) {
    throw OutboxError.invalidPayload("payload must be a JSON object");
  }
  const payloadVersion = payload["payloadVersion"];
  if (
    typeof payloadVersion !== "number" ||
    !Number.isSafeInteger(payloadVersion) ||
    payloadVersion <= 0
  ) {
    throw OutboxError.invalidPayload("payload.payloadVersion must be a positive integer");
  }
  if (payloadVersion !== message.payloadVersion) {
    throw OutboxError.invalidPayload("payload.payloadVersion must match message payloadVersion");
  }
}

function isRecord(value: unknown): value is OutboxPayload {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
