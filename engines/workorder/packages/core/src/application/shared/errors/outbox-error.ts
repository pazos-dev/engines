import { ApplicationError } from "./application-error.js";

export type OutboxErrorCode = "OUTBOX_DUPLICATE_MESSAGE";

/** Errores del protocolo de mensajes durables del outbox. */
export class OutboxError extends ApplicationError {
  readonly code: OutboxErrorCode;

  private constructor(code: OutboxErrorCode, name: string, message: string) {
    super(message, name);
    this.code = code;
  }

  static duplicateMessage(topic: string, idempotencyKey: string): OutboxError {
    return new OutboxError(
      "OUTBOX_DUPLICATE_MESSAGE",
      "OutboxDuplicateMessageError",
      `an outbox message already exists for topic ${topic} and idempotency key ${idempotencyKey}`,
    );
  }
}
