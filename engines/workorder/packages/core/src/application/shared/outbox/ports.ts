export type OutboxPayload = Readonly<Record<string, unknown>>;

export type OutboxMessageStatus = "pending" | "processing" | "done" | "failed";

/** Sobre de un hecho del productor, con version de payload obligatoria (docs/outbox-inbox.md). */
export interface OutboxMessage {
  readonly producer: string;
  readonly messageId: string;
  readonly topic: string;
  readonly companyId: string;
  readonly aggregateId: string;
  readonly idempotencyKey: string;
  readonly payloadVersion: number;
  readonly payload: OutboxPayload;
}

export interface StoredOutboxMessage extends OutboxMessage {
  readonly status: OutboxMessageStatus;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Escritura del outbox en la misma transaccion del hecho que lo origina; solo agrega. */
export interface OutboxStore {
  enqueue(message: OutboxMessage): Promise<void>;
}
