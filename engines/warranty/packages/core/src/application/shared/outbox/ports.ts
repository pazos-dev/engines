export type OutboxPayload = Readonly<Record<string, unknown>>;

/** Mensaje a persistir en la misma transaccion del hecho que lo origina. */
export interface OutboxMessageRequest {
  readonly id: string;
  readonly topic: string;
  readonly aggregateId: string;
  readonly idempotencyKey: string;
  readonly payload: OutboxPayload;
}

/** Enrutamiento del host: una entrega por consumidor enrutado a un mensaje. */
export interface OutboxDeliveryRequest {
  readonly messageId: string;
  readonly consumer: string;
}

export interface OutboxClaimRequest {
  readonly consumer: string;
  readonly worker: string;
  readonly limit: number;
  readonly leaseMs: number;
  readonly maxAttempts: number;
}

export interface ClaimedOutboxDelivery {
  readonly producer: string;
  readonly companyId: string;
  readonly messageId: string;
  readonly consumer: string;
  readonly topic: string;
  readonly aggregateId: string;
  readonly idempotencyKey: string;
  readonly payload: OutboxPayload;
  readonly claimId: string;
  readonly attempts: number;
  readonly lockedUntil: Date;
}

export interface OutboxDeliveryRef {
  readonly messageId: string;
  readonly consumer: string;
  readonly claimId: string;
}

export interface OutboxRenewLeaseRequest extends OutboxDeliveryRef {
  readonly leaseMs: number;
}

export interface OutboxFailRequest extends OutboxDeliveryRef {
  readonly error: string;
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
}

export interface OutboxFailureOutcome {
  readonly status: "pending" | "failed";
  readonly attempts: number;
  readonly availableAt: Date;
  readonly lastError: string | null;
}

export interface OutboxRequeueRequest {
  readonly messageId: string;
  readonly consumer?: string | undefined;
}

/**
 * Mensajes durables del productor y su entrega por consumidor.
 *
 * El enqueue y el agregado de entregas corren en la transaccion del hecho; el worker reclama con
 * lease, renueva y transiciona condicionalmente por `claimId` y `processing`. El padre mantiene su
 * resumen derivado de las entregas dentro de la misma transaccion.
 */
export interface OutboxStore {
  enqueue(request: OutboxMessageRequest): Promise<void>;
  addDelivery(request: OutboxDeliveryRequest): Promise<void>;
  claim(request: OutboxClaimRequest): Promise<readonly ClaimedOutboxDelivery[]>;
  renewLease(request: OutboxRenewLeaseRequest): Promise<Date | null>;
  markDone(request: OutboxDeliveryRef): Promise<boolean>;
  markFailed(request: OutboxFailRequest): Promise<OutboxFailureOutcome | null>;
  requeue(request: OutboxRequeueRequest): Promise<number>;
}
