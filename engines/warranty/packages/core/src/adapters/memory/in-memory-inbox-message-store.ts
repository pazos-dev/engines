import { IdempotencyError } from "../../application/shared/index.js";
import type { WarrantyFactConsumeResult } from "../../application/inbox/index.js";
import type {
  InboxMessageRecord,
  WarrantyInboxMessageStore,
} from "../../application/inbox/index.js";
import { inboxMessageKey } from "./memory-state.js";
import type { MemoryState } from "./memory-state.js";

export function createMemoryInboxMessageStore(
  current: () => MemoryState,
): WarrantyInboxMessageStore {
  return {
    async find(identity) {
      const record = current().inbox.get(
        inboxMessageKey(identity.producer, identity.consumer, identity.messageId),
      );
      return record === undefined ? null : cloneRecord(record);
    },
    async insert(record) {
      const state = current();
      const key = inboxMessageKey(record.producer, record.consumer, record.messageId);
      const existing = state.inbox.get(key);
      if (existing !== undefined) {
        if (existing.payloadFingerprint !== record.payloadFingerprint) {
          throw IdempotencyError.keyConflict("consume-warranty-fact");
        }
        return { status: "existing", record: cloneRecord(existing) };
      }
      const stored = cloneRecord(record);
      state.inbox.set(key, stored);
      return { status: "inserted", record: cloneRecord(stored) };
    },
  };
}

function cloneRecord(record: InboxMessageRecord): InboxMessageRecord {
  return {
    producer: record.producer,
    consumer: record.consumer,
    messageId: record.messageId,
    topic: record.topic,
    payloadVersion: record.payloadVersion,
    payloadFingerprint: record.payloadFingerprint,
    status: record.status,
    result: cloneResult(record.result),
    receivedAt: new Date(record.receivedAt.getTime()),
    processedAt: new Date(record.processedAt.getTime()),
  };
}

function cloneResult(result: WarrantyFactConsumeResult): WarrantyFactConsumeResult {
  if (result.outcome === "no-grant") {
    return { ...result, unitIds: Object.freeze([...result.unitIds]) };
  }
  return {
    ...result,
    subject: {
      ...result.subject,
      physicalReferences: Object.freeze(
        result.subject.physicalReferences.map((reference) => ({ ...reference })),
      ),
    },
  };
}
