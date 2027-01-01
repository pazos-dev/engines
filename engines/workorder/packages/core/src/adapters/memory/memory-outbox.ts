import { OutboxError } from "../../application/index.js";
import type {
  Clock,
  OutboxMessage,
  OutboxStore,
  StoredOutboxMessage,
} from "../../application/index.js";
import type { CompanyScope } from "../../domain/index.js";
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
    async enqueue(message) {
      validateMessage(message, scope);
      const { producer, messageId, topic, idempotencyKey } = message;
      // El estado es de una sola empresa: ambas unicidades quedan acotadas a ella.
      for (const existing of state.outbox.values()) {
        if (
          (existing.producer === producer && existing.messageId === messageId) ||
          (existing.topic === topic && existing.idempotencyKey === idempotencyKey)
        ) {
          throw OutboxError.duplicateMessage(topic, idempotencyKey);
        }
      }
      const now = clock.now();
      state.outbox.set(
        JSON.stringify([producer, messageId]),
        copyOutboxMessage({ ...message, status: "pending", createdAt: now, updatedAt: now }),
      );
    },
  };
}

/** Copia profunda de ida y de vuelta: nada de lo entregado altera lo guardado. */
export function copyOutboxMessage(message: StoredOutboxMessage): StoredOutboxMessage {
  return Object.freeze({
    ...message,
    payload: Object.freeze(JSON.parse(JSON.stringify(message.payload)) as typeof message.payload),
    createdAt: new Date(message.createdAt.getTime()),
    updatedAt: new Date(message.updatedAt.getTime()),
  });
}

/** Contrato del sobre de docs/outbox-inbox.md. */
function validateMessage(message: OutboxMessage, scope: CompanyScope): void {
  if (message.companyId !== scope.companyId) {
    throw OutboxError.invalidRequest("companyId must match the authorized company");
  }
  for (const field of REQUIRED_TEXT_FIELDS) {
    const value = message[field];
    if (typeof value !== "string" || value === "") {
      throw OutboxError.invalidRequest(`${field} must be a non-empty string`);
    }
  }
  const { payload, payloadVersion } = message;
  if (!Number.isSafeInteger(payloadVersion) || payloadVersion <= 0) {
    throw OutboxError.invalidPayload("payloadVersion must be a positive integer");
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw OutboxError.invalidPayload("payload must be a JSON object");
  }
  if (payload["payloadVersion"] !== payloadVersion) {
    throw OutboxError.invalidPayload("payload.payloadVersion must match the message");
  }
}
