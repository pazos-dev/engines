import { ApplicationError } from "./application-error.js";

export type OutboxErrorCode =
  | "INVALID_OUTBOX_PAYLOAD"
  | "INVALID_OUTBOX_REQUEST"
  | "OUTBOX_DUPLICATE_MESSAGE"
  | "OUTBOX_MESSAGE_NOT_FOUND";

/** Errores del protocolo de mensajes durables del outbox. */
export class OutboxError extends ApplicationError {
  readonly code: OutboxErrorCode;

  private constructor(code: OutboxErrorCode, name: string, message: string) {
    super(message, name);
    this.code = code;
  }

  static invalidPayload(detail: string): OutboxError {
    return new OutboxError(
      "INVALID_OUTBOX_PAYLOAD",
      "InvalidOutboxPayloadError",
      `the outbox payload must be an object with a positive integer payloadVersion: ${detail}`,
    );
  }

  static invalidRequest(detail: string): OutboxError {
    return new OutboxError(
      "INVALID_OUTBOX_REQUEST",
      "InvalidOutboxRequestError",
      `invalid outbox request: ${detail}`,
    );
  }

  static duplicateMessage(topic: string, idempotencyKey: string): OutboxError {
    return new OutboxError(
      "OUTBOX_DUPLICATE_MESSAGE",
      "OutboxDuplicateMessageError",
      `an outbox message already exists for topic ${topic} and idempotency key ${idempotencyKey}`,
    );
  }

  static messageNotFound(messageId: string): OutboxError {
    return new OutboxError(
      "OUTBOX_MESSAGE_NOT_FOUND",
      "OutboxMessageNotFoundError",
      `the outbox message ${messageId} was not found in this company`,
    );
  }
}
