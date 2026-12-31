import type { Clock, IdGenerator, WorkOrderTransaction } from "@pazos-dev/workorder-core";

import type { PgSession } from "../pg/index.js";
import { PgIdempotencyStore } from "./idempotency-store.js";
import { PgNoteRepository } from "./note-store.js";
import { PgOrderRepository } from "./order-store.js";
import { PgHistoryRepository, PgIntakeRepository, PgNumberSequence } from "./record-stores.js";
import { unavailablePorts } from "./unavailable.js";

export interface TransactionOptions {
  readonly clock: Clock;
  readonly idGenerator: IdGenerator;
}

/** Puertos sobre una sesion: cada operacion usa la transaccion y el ambito activos. */
export function createWorkOrderTransaction(
  session: PgSession,
  { clock, idGenerator }: TransactionOptions,
): WorkOrderTransaction {
  const orders = new PgOrderRepository(session);
  return {
    orders,
    intakes: new PgIntakeRepository(session),
    notes: new PgNoteRepository(session, orders),
    ...unavailablePorts(),
    numbers: new PgNumberSequence(session),
    history: new PgHistoryRepository(session),
    idempotency: new PgIdempotencyStore(session),
    clock,
    idGenerator,
  };
}
