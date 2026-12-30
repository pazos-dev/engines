import { OutboxError } from "../../application/shared/index.js";
import type {
  Clock,
  OutboxMessage,
  OutboxStore,
  StoredOutboxMessage,
} from "../../application/shared/index.js";
import type { CompanyScope } from "../../domain/index.js";
import { cloneJson, outboxMessageKey } from "./memory-state.js";
import type { MemoryCompanyState } from "./memory-state.js";

const REQUIRED_TEXT_FIELDS = [
  "producer",
  "messageId",
  "topic",
  "aggregateId",
  "idempotencyKey",
] as const;

export function createMemoryOutboxStore(
  state: MemoryCompanyState,
  scope: CompanyScope,
  clock: Clock,
): OutboxStore {
  return {
    async enqueue(message: OutboxMessage): Promise<void> {
      validateMessage(message, scope);
      for (const existing of state.outbox.values()) {
        if (existing.producer === message.producer && existing.messageId === message.messageId) {
          throw OutboxError.duplicateMessage(message.topic, message.idempotencyKey);
        }
        if (
          existing.topic === message.topic &&
          existing.idempotencyKey === message.idempotencyKey
        ) {
          throw OutboxError.duplicateMessage(message.topic, message.idempotencyKey);
        }
      }
      const now = clock.now();
      const payload = Object.freeze(cloneJson(message.payload));
      const stored: StoredOutboxMessage = Object.freeze({
        producer: message.producer,
        messageId: message.messageId,
        topic: message.topic,
        companyId: message.companyId,
        aggregateId: message.aggregateId,
        idempotencyKey: message.idempotencyKey,
        payloadVersion: message.payloadVersion,
        payload,
        status: "pending",
        createdAt: new Date(now.getTime()),
        updatedAt: new Date(now.getTime()),
      });
      state.outbox.set(outboxMessageKey(message.producer, message.messageId), stored);
    },
  };
}

function validateMessage(message: OutboxMessage, scope: CompanyScope): void {
  if (message.companyId !== scope.companyId) {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
