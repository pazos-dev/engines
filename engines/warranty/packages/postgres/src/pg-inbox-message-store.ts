import {
  IdempotencyError,
  type GrantSubjectDto,
  type InboxMessageIdentity,
  type InboxMessageRecord,
  type WarrantyFactConsumeResult,
  type WarrantyInboxMessageStore,
} from "@pazos-dev/warranty-core/internal";
import type { PoolClient } from "pg";

import { WarrantyPostgresError } from "./errors.js";
import type { PgSession } from "./pg-session.js";

const COLUMNS =
  "producer, consumer, message_id, topic, payload_version, payload_fingerprint, status, " +
  "result, received_at, processed_at";

interface InboxMessageRow {
  readonly producer: string;
  readonly consumer: string;
  readonly message_id: string;
  readonly topic: string;
  readonly payload_version: number;
  readonly payload_fingerprint: string;
  readonly status: string;
  readonly result: unknown;
  readonly received_at: Date | string;
  readonly processed_at: Date | string;
}

/** Repositorio de inbox por empresa: clave compuesta (producer, consumer, message_id) con RLS. */
export function createPgInboxMessageStore(
  session: PgSession,
  companyId: string,
): WarrantyInboxMessageStore {
  return {
    async find(identity: InboxMessageIdentity): Promise<InboxMessageRecord | null> {
      return session.withCompany(async (client) => findInboxMessageWithClient(client, identity));
    },
    async insert(record: InboxMessageRecord) {
      return session.withCompany(async (client) => {
        const inserted = await client.query<InboxMessageRow>(
          `insert into warranty.inbox_message
             (company_id, producer, consumer, message_id, topic, payload_version,
              payload_fingerprint, status, result, received_at, processed_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)
           on conflict (company_id, producer, consumer, message_id) do nothing
           returning ${COLUMNS}`,
          [
            companyId,
            record.producer,
            record.consumer,
            record.messageId,
            record.topic,
            record.payloadVersion,
            record.payloadFingerprint,
            record.status,
            JSON.stringify(record.result),
            record.receivedAt.toISOString(),
            record.processedAt.toISOString(),
          ],
        );
        const insertedRow = inserted.rows[0];
        if (insertedRow !== undefined) {
          return { status: "inserted" as const, record: inboxRecordFromRow(insertedRow) };
        }
        const existing = await findInboxMessageWithClient(client, record);
        if (existing === null) {
          throw WarrantyPostgresError.invalidRow(
            "inbox message conflict did not find an existing row under the current scope",
          );
        }
        if (existing.payloadFingerprint !== record.payloadFingerprint) {
          throw IdempotencyError.keyConflict("consume-warranty-fact");
        }
        return { status: "existing" as const, record: existing };
      });
    },
  };
}

async function findInboxMessageWithClient(
  client: PoolClient,
  identity: InboxMessageIdentity,
): Promise<InboxMessageRecord | null> {
  const { rows } = await client.query<InboxMessageRow>(
    `select ${COLUMNS} from warranty.inbox_message
      where producer = $1 and consumer = $2 and message_id = $3`,
    [identity.producer, identity.consumer, identity.messageId],
  );
  const row = rows[0];
  return row === undefined ? null : inboxRecordFromRow(row);
}

function inboxRecordFromRow(row: InboxMessageRow): InboxMessageRecord {
  try {
    if (row.status !== "processed" && row.status !== "ignored") {
      throw new Error(`unsupported inbox status ${row.status}`);
    }
    return {
      producer: row.producer,
      consumer: row.consumer,
      messageId: row.message_id,
      topic: row.topic,
      payloadVersion: row.payload_version,
      payloadFingerprint: row.payload_fingerprint,
      status: row.status,
      result: parseResult(row.result),
      receivedAt: parseInstant(row.received_at, "received_at"),
      processedAt: parseInstant(row.processed_at, "processed_at"),
    };
  } catch (error) {
    throw WarrantyPostgresError.invalidRow(
      `could not rebuild inbox message ${row.message_id}: ${errorMessage(error)}`,
      { cause: error },
    );
  }
}

function parseResult(value: unknown): WarrantyFactConsumeResult {
  if (!isObject(value)) {
    throw new Error("result must be an object");
  }
  if (value.outcome === "grant") {
    const eventKind = value.eventKind;
    if (
      eventKind !== "product-delivery" &&
      eventKind !== "service-delivery" &&
      eventKind !== "goods-receipt"
    ) {
      throw new Error("unsupported grant outcome eventKind");
    }
    const direction = value.direction;
    if (direction !== "issued" && direction !== "received") {
      throw new Error("unsupported grant outcome direction");
    }
    const occurredAt = value.occurredAt;
    if (occurredAt !== undefined && occurredAt !== null && typeof occurredAt !== "string") {
      throw new Error("grant outcome occurredAt must be a string when present");
    }
    return {
      outcome: "grant",
      grantId: requireText(value.grantId, "grantId"),
      direction,
      eventKind,
      factId: requireText(value.factId, "factId"),
      subject: parseSubject(value.subject),
      ...(typeof occurredAt === "string" ? { occurredAt } : {}),
    };
  }
  if (value.outcome === "no-grant") {
    if (value.reason !== "return-fact") {
      throw new Error(`unsupported no-grant reason ${String(value.reason)}`);
    }
    const eventKind = value.eventKind;
    if (eventKind !== "customer-return" && eventKind !== "supplier-return") {
      throw new Error("unsupported return outcome eventKind");
    }
    const tracking = value.tracking;
    if (tracking !== "quantity" && tracking !== "unit") {
      throw new Error("unsupported return outcome tracking");
    }
    return {
      outcome: "no-grant",
      reason: "return-fact",
      eventKind,
      factId: requireText(value.factId, "factId"),
      sourceDocumentId: nullableText(value.sourceDocumentId, "sourceDocumentId"),
      sourceLineId: nullableText(value.sourceLineId, "sourceLineId"),
      partyId: nullableText(value.partyId, "partyId"),
      sellableId: nullableText(value.sellableId, "sellableId"),
      quantity: requireText(value.quantity, "quantity"),
      unitIds: stringList(value.unitIds, "unitIds"),
      occurredAt: nullableText(value.occurredAt, "occurredAt"),
      tracking,
      policyId: nullableText(value.policyId, "policyId"),
    };
  }
  throw new Error(`unsupported inbox result outcome ${String(value.outcome)}`);
}

function parseSubject(value: unknown): GrantSubjectDto {
  if (!isObject(value)) {
    throw new Error("result subject must be an object");
  }
  const kind = value.kind;
  if (kind !== "quantity" && kind !== "unit") {
    throw new Error("result subject kind must be quantity or unit");
  }
  const sellableId = requireText(value.sellableId, "subject.sellableId");
  const quantity = requireText(value.quantity, "subject.quantity");
  const physicalReferences = parsePhysicalReferences(value.physicalReferences);
  if (kind === "unit") {
    return {
      kind,
      sellableId,
      quantity,
      unitId: requireText(value.unitId, "subject.unitId"),
      physicalReferences,
    };
  }
  return { kind, sellableId, quantity, physicalReferences };
}

function parsePhysicalReferences(
  value: unknown,
): readonly { readonly type: string; readonly value: string }[] {
  if (!Array.isArray(value)) {
    throw new Error("subject physicalReferences must be an array");
  }
  return value.map((entry) => {
    if (!isObject(entry)) {
      throw new Error("subject physical reference must be an object");
    }
    return {
      type: requireText(entry.type, "physicalReference.type"),
      value: requireText(entry.value, "physicalReference.value"),
    };
  });
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value;
}

function nullableText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  return requireText(value, field);
}

function stringList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw new Error(`${field} must be an array`);
  }
  return value.map((entry) => requireText(entry, `${field} entry`));
}

function parseInstant(value: Date | string, field: string): Date {
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    throw new Error(`${field} must be a valid instant`);
  }
  return parsed;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
