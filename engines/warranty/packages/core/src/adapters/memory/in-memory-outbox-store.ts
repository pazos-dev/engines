import { OutboxError } from "../../application/shared/errors/index.js";
import type {
  ClaimedOutboxDelivery,
  OutboxClaimRequest,
  OutboxDeliveryRef,
  OutboxDeliveryRequest,
  OutboxFailRequest,
  OutboxFailureOutcome,
  OutboxMessageRequest,
  OutboxPayload,
  OutboxRenewLeaseRequest,
  OutboxRequeueRequest,
  OutboxStore,
} from "../../application/shared/index.js";
import { outboxDeliveryKey } from "./memory-state.js";
import type {
  MemoryOutboxDelivery,
  MemoryOutboxMessage,
  MemoryOutboxStatus,
  MemoryState,
} from "./memory-state.js";

const OUTBOX_PRODUCER = "warranty";

export interface MemoryOutboxMessageView extends MemoryOutboxMessage {
  readonly payload: OutboxPayload;
}

export interface MemoryOutboxStore extends OutboxStore {
  listMessages(): readonly MemoryOutboxMessageView[];
  listDeliveries(): readonly MemoryOutboxDelivery[];
}

/**
 * Outbox funcional en memoria con paridad de contrato con el adaptador PostgreSQL.
 * Trabaja sobre el estado transaccional activo del store, asi un rollback descarta mensajes y
 * entregas junto con el resto del hecho.
 */
export function createMemoryOutboxStore(
  current: () => MemoryState,
  companyId: string,
): MemoryOutboxStore {
  let claimSequence = 0;

  const recalculate = (state: MemoryState, messageIds: readonly string[], now: Date): void => {
    for (const messageId of [...new Set(messageIds)].toSorted()) {
      const message = state.outboxMessages.get(messageId);
      if (message === undefined) continue;
      const deliveries = [...state.outboxDeliveries.values()].filter(
        (delivery) => delivery.messageId === messageId,
      );
      const total = deliveries.length;
      const done = deliveries.filter((delivery) => delivery.status === "done").length;
      const failed = deliveries.filter((delivery) => delivery.status === "failed").length;
      const finished = done + failed;
      const status: MemoryOutboxStatus =
        total === 0
          ? "pending"
          : done === total
            ? "done"
            : finished === total && failed > 0
              ? "failed"
              : "processing";
      state.outboxMessages.set(messageId, { ...message, status, updatedAt: cloneDate(now) });
    }
  };

  return {
    async enqueue(request: OutboxMessageRequest): Promise<void> {
      const id = requireText(request.id, "id");
      const topic = requireText(request.topic, "topic");
      const aggregateId = requireText(request.aggregateId, "aggregateId");
      const idempotencyKey = requireText(request.idempotencyKey, "idempotencyKey");
      const payload = validatePayload(request.payload);
      const state = current();
      const duplicate = [...state.outboxMessages.values()].some(
        (message) =>
          message.id === id ||
          (message.topic === topic && message.idempotencyKey === idempotencyKey),
      );
      if (duplicate) {
        throw OutboxError.duplicateMessage(topic, idempotencyKey);
      }
      const now = new Date();
      state.outboxMessages.set(id, {
        id,
        topic,
        aggregateId,
        idempotencyKey,
        payload: clonePayload(payload),
        status: "pending",
        createdAt: now,
        updatedAt: now,
      });
    },

    async addDelivery(request: OutboxDeliveryRequest): Promise<void> {
      const messageId = requireText(request.messageId, "messageId");
      const consumer = requireText(request.consumer, "consumer");
      const state = current();
      const message = state.outboxMessages.get(messageId);
      if (message === undefined) {
        throw OutboxError.messageNotFound(messageId);
      }
      const key = outboxDeliveryKey(messageId, consumer);
      if (!state.outboxDeliveries.has(key)) {
        const now = new Date();
        state.outboxDeliveries.set(key, {
          messageId,
          consumer,
          status: "pending",
          attempts: 0,
          availableAt: now,
          lockedBy: null,
          lockedUntil: null,
          claimId: null,
          lastError: null,
          createdAt: now,
          updatedAt: now,
        });
      }
      recalculate(state, [messageId], new Date());
    },

    async claim(request: OutboxClaimRequest): Promise<readonly ClaimedOutboxDelivery[]> {
      const consumer = requireText(request.consumer, "consumer");
      const worker = requireText(request.worker, "worker");
      const limit = requirePositiveInteger(request.limit, "limit");
      const leaseMs = requirePositiveInteger(request.leaseMs, "leaseMs");
      const maxAttempts = requirePositiveInteger(request.maxAttempts, "maxAttempts");
      const state = current();
      const now = new Date();
      const nowMs = now.getTime();
      const touched: string[] = [];

      const stale = [...state.outboxDeliveries.entries()]
        .filter(([, delivery]) => {
          if (delivery.consumer !== consumer || delivery.attempts < maxAttempts) {
            return false;
          }
          if (delivery.status === "pending") {
            return true;
          }
          return (
            delivery.status === "processing" &&
            delivery.lockedUntil !== null &&
            delivery.lockedUntil.getTime() <= nowMs
          );
        })
        .map(([key, delivery]) => ({ key, delivery }))
        .toSorted(compareDeliveries)
        .slice(0, limit);
      for (const { key, delivery } of stale) {
        const reason =
          delivery.status === "processing"
            ? "lease expired after maximum attempts"
            : "maximum attempts reached";
        state.outboxDeliveries.set(key, {
          ...delivery,
          status: "failed",
          claimId: null,
          lockedBy: null,
          lockedUntil: null,
          lastError: delivery.lastError ?? reason,
          updatedAt: cloneDate(now),
        });
        touched.push(delivery.messageId);
      }

      const candidates = [...state.outboxDeliveries.entries()]
        .filter(([, delivery]) => {
          if (delivery.consumer !== consumer) return false;
          if (delivery.attempts >= maxAttempts) return false;
          if (delivery.availableAt.getTime() > nowMs) return false;
          return (
            delivery.status === "pending" ||
            (delivery.status === "processing" &&
              delivery.lockedUntil !== null &&
              delivery.lockedUntil.getTime() <= nowMs)
          );
        })
        .map(([key, delivery]) => ({ key, delivery }))
        .toSorted(compareDeliveries)
        .slice(0, limit);

      const claimed: ClaimedOutboxDelivery[] = [];
      for (const { key, delivery } of candidates) {
        claimSequence += 1;
        const claimId = `memory-outbox-claim-${claimSequence}`;
        const lockedUntil = new Date(nowMs + leaseMs);
        const updated: MemoryOutboxDelivery = {
          ...delivery,
          status: "processing",
          claimId,
          lockedBy: worker,
          lockedUntil,
          attempts: delivery.attempts + 1,
          updatedAt: cloneDate(now),
        };
        state.outboxDeliveries.set(key, updated);
        touched.push(updated.messageId);
        const message = state.outboxMessages.get(updated.messageId);
        if (message === undefined) {
          throw new Error(`invariant: outbox message ${updated.messageId} is missing`);
        }
        claimed.push({
          producer: OUTBOX_PRODUCER,
          companyId,
          messageId: updated.messageId,
          consumer: updated.consumer,
          topic: message.topic,
          aggregateId: message.aggregateId,
          idempotencyKey: message.idempotencyKey,
          payload: clonePayload(message.payload),
          claimId,
          attempts: updated.attempts,
          lockedUntil: cloneDate(lockedUntil),
        });
      }

      recalculate(state, touched, now);
      return claimed.toSorted((left, right) => {
        const message = compareText(left.messageId, right.messageId);
        return message !== 0 ? message : compareText(left.consumer, right.consumer);
      });
    },

    async renewLease(request: OutboxRenewLeaseRequest): Promise<Date | null> {
      const messageId = requireText(request.messageId, "messageId");
      const consumer = requireText(request.consumer, "consumer");
      const claimId = requireText(request.claimId, "claimId");
      const leaseMs = requirePositiveInteger(request.leaseMs, "leaseMs");
      const state = current();
      const key = outboxDeliveryKey(messageId, consumer);
      const delivery = state.outboxDeliveries.get(key);
      if (
        delivery === undefined ||
        delivery.claimId !== claimId ||
        delivery.status !== "processing"
      ) {
        return null;
      }
      const now = new Date();
      const lockedUntil = new Date(now.getTime() + leaseMs);
      state.outboxDeliveries.set(key, {
        ...delivery,
        lockedUntil,
        updatedAt: cloneDate(now),
      });
      return cloneDate(lockedUntil);
    },

    async markDone(request: OutboxDeliveryRef): Promise<boolean> {
      const messageId = requireText(request.messageId, "messageId");
      const consumer = requireText(request.consumer, "consumer");
      const claimId = requireText(request.claimId, "claimId");
      const state = current();
      const key = outboxDeliveryKey(messageId, consumer);
      const delivery = state.outboxDeliveries.get(key);
      if (
        delivery === undefined ||
        delivery.claimId !== claimId ||
        delivery.status !== "processing"
      ) {
        return false;
      }
      const now = new Date();
      state.outboxDeliveries.set(key, {
        ...delivery,
        status: "done",
        claimId: null,
        lockedBy: null,
        lockedUntil: null,
        lastError: null,
        updatedAt: cloneDate(now),
      });
      recalculate(state, [messageId], now);
      return true;
    },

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
      const state = current();
      const key = outboxDeliveryKey(messageId, consumer);
      const delivery = state.outboxDeliveries.get(key);
      if (
        delivery === undefined ||
        delivery.claimId !== claimId ||
        delivery.status !== "processing"
      ) {
        return null;
      }
      const now = new Date();
      const status: MemoryOutboxStatus = delivery.attempts >= maxAttempts ? "failed" : "pending";
      const availableAt =
        status === "failed"
          ? cloneDate(delivery.availableAt)
          : new Date(
              now.getTime() +
                Math.min(baseDelayMs * 2 ** Math.max(delivery.attempts - 1, 0), maxDelayMs),
            );
      const updated: MemoryOutboxDelivery = {
        ...delivery,
        status,
        availableAt,
        lastError: error,
        claimId: null,
        lockedBy: null,
        lockedUntil: null,
        updatedAt: cloneDate(now),
      };
      state.outboxDeliveries.set(key, updated);
      recalculate(state, [messageId], now);
      return {
        status: status === "failed" ? "failed" : "pending",
        attempts: updated.attempts,
        availableAt: cloneDate(availableAt),
        lastError: error,
      };
    },

    async requeue(request: OutboxRequeueRequest): Promise<number> {
      const messageId = requireText(request.messageId, "messageId");
      const consumer =
        request.consumer === undefined ? null : requireText(request.consumer, "consumer");
      const state = current();
      const now = new Date();
      let count = 0;
      for (const [key, delivery] of [...state.outboxDeliveries.entries()]) {
        if (
          delivery.messageId !== messageId ||
          delivery.status !== "failed" ||
          (consumer !== null && delivery.consumer !== consumer)
        ) {
          continue;
        }
        state.outboxDeliveries.set(key, {
          ...delivery,
          status: "pending",
          attempts: 0,
          availableAt: cloneDate(now),
          lastError: null,
          claimId: null,
          lockedBy: null,
          lockedUntil: null,
          updatedAt: cloneDate(now),
        });
        count += 1;
      }
      if (count > 0) {
        recalculate(state, [messageId], now);
      }
      return count;
    },

    listMessages(): readonly MemoryOutboxMessageView[] {
      return [...current().outboxMessages.values()]
        .toSorted((left, right) => compareText(left.id, right.id))
        .map((message) => ({
          ...message,
          payload: clonePayload(message.payload),
          createdAt: cloneDate(message.createdAt),
          updatedAt: cloneDate(message.updatedAt),
        }));
    },

    listDeliveries(): readonly MemoryOutboxDelivery[] {
      return [...current().outboxDeliveries.values()]
        .toSorted((left, right) => {
          const message = compareText(left.messageId, right.messageId);
          return message !== 0 ? message : compareText(left.consumer, right.consumer);
        })
        .map((delivery) => ({
          ...delivery,
          availableAt: cloneDate(delivery.availableAt),
          lockedUntil: delivery.lockedUntil === null ? null : cloneDate(delivery.lockedUntil),
          createdAt: cloneDate(delivery.createdAt),
          updatedAt: cloneDate(delivery.updatedAt),
        }));
    },
  };
}

function validatePayload(value: unknown): OutboxPayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw OutboxError.invalidPayload("expected a JSON object");
  }
  const payload = value as OutboxPayload;
  const version = payload.payloadVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw OutboxError.invalidPayload("payloadVersion must be a positive integer");
  }
  return payload;
}

function clonePayload(payload: OutboxPayload): OutboxPayload {
  return JSON.parse(JSON.stringify(payload)) as OutboxPayload;
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw OutboxError.invalidRequest(`${field} must be a non-empty string`);
  }
  return value;
}

function requirePositiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw OutboxError.invalidRequest(`${field} must be a positive integer`);
  }
  return value;
}

function requireNonNegativeInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw OutboxError.invalidRequest(`${field} must be a non-negative integer`);
  }
  return value;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw OutboxError.invalidRequest(`${field} must be a string`);
  }
  return value;
}

function compareDeliveries(
  left: { readonly delivery: MemoryOutboxDelivery },
  right: { readonly delivery: MemoryOutboxDelivery },
): number {
  const available = left.delivery.availableAt.getTime() - right.delivery.availableAt.getTime();
  if (available !== 0) return available;
  const created = left.delivery.createdAt.getTime() - right.delivery.createdAt.getTime();
  if (created !== 0) return created;
  const message = compareText(left.delivery.messageId, right.delivery.messageId);
  return message !== 0 ? message : compareText(left.delivery.consumer, right.delivery.consumer);
}

function cloneDate(value: Date): Date {
  return new Date(value.getTime());
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
