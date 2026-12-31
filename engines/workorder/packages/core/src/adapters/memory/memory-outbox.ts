import { OutboxError } from "../../application/index.js";
import type { Clock, OutboxStore, StoredOutboxMessage } from "../../application/index.js";
import type { MemoryCompanyState } from "./memory-state.js";

export function createMemoryOutboxStore(state: MemoryCompanyState, clock: Clock): OutboxStore {
  return {
    async enqueue(message) {
      // La clave identifica el hecho; el id del mensaje es la misma cadena.
      if (state.outbox.has(message.messageId)) {
        throw OutboxError.duplicateMessage(message.topic, message.idempotencyKey);
      }
      const now = clock.now();
      state.outbox.set(
        message.messageId,
        copyOutboxMessage({
          ...message,
          status: "pending",
          createdAt: now,
          updatedAt: now,
        }),
      );
    },
  };
}

/** Copia de ida y de vuelta: nada de lo entregado altera lo guardado. */
export function copyOutboxMessage(message: StoredOutboxMessage): StoredOutboxMessage {
  return Object.freeze({
    ...message,
    payload: Object.freeze({ ...message.payload }),
    createdAt: new Date(message.createdAt.getTime()),
    updatedAt: new Date(message.updatedAt.getTime()),
  });
}
