import {
  OutboxError,
  type OutboxMessage,
  type OutboxPayload,
  type OutboxStore,
} from "@pazos-dev/valuation-core";

import { pgErrorCode, type PgTx } from "./pg-transaction.js";

const REQUIRED_TEXT_FIELDS = [
  "producer",
  "messageId",
  "topic",
  "aggregateId",
  "idempotencyKey",
] as const;

function validateMessage(message: OutboxMessage, companyId: string): OutboxPayload {
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    throw OutboxError.invalidRequest("message must be an object");
  }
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
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw OutboxError.invalidPayload("payload must be a JSON object");
  }
  const payloadRecord = payload as OutboxPayload;
  const payloadVersion = payloadRecord["payloadVersion"];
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
  return payloadRecord;
}

export function createPgOutboxStore(tx: PgTx): OutboxStore {
  return {
    async enqueue(message) {
      const payload = validateMessage(message, tx.companyId);
      try {
        await tx.client.query(
          `insert into valuation.outbox_message
             (company_id, producer, id, topic, aggregate_id, payload, idempotency_key, status)
           values ($1, $2, $3, $4, $5, $6::jsonb, $7, 'pending')`,
          [
            tx.companyId,
            message.producer,
            message.messageId,
            message.topic,
            message.aggregateId,
            JSON.stringify(payload),
            message.idempotencyKey,
          ],
        );
      } catch (error) {
        if (pgErrorCode(error) === "23505") {
          throw OutboxError.duplicateMessage(message.topic, message.idempotencyKey);
        }
        throw error;
      }
    },
  };
}
