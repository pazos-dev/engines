import type { WarrantyGrantStore } from "../grants/index.js";
import type { WarrantyFactConsumeResult } from "./dto.js";

export type InboxMessageStatus = "processed" | "ignored";

export interface InboxMessageIdentity {
  readonly producer: string;
  readonly consumer: string;
  readonly messageId: string;
}

export interface InboxMessageRecord extends InboxMessageIdentity {
  readonly topic: string;
  readonly payloadVersion: number;
  readonly payloadFingerprint: string;
  readonly status: InboxMessageStatus;
  readonly result: WarrantyFactConsumeResult;
  readonly receivedAt: Date;
  readonly processedAt: Date;
}

export type InboxMessageInsertResult =
  | { readonly status: "inserted"; readonly record: InboxMessageRecord }
  | { readonly status: "existing"; readonly record: InboxMessageRecord };

/**
 * Registro durable de mensajes consumidos por la empresa del ambito.
 * `find` devuelve el resultado guardado; `insert` es atomico con el efecto y resuelve la clave
 * existente por fingerprint (mismo fingerprint: replay; distinto: conflicto).
 */
export interface WarrantyInboxMessageStore {
  find(identity: InboxMessageIdentity): Promise<InboxMessageRecord | null>;
  insert(record: InboxMessageRecord): Promise<InboxMessageInsertResult>;
}

/** Store de hechos de Billing: garantias, snapshots, idempotencia e inbox en la misma UoW. */
export interface WarrantyFactStore extends WarrantyGrantStore {
  readonly inbox: WarrantyInboxMessageStore;
}
