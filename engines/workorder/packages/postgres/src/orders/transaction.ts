import type { Clock, IdGenerator, WorkOrderTransaction } from "@pazos-dev/workorder-core";

import { PgOutboxStore } from "../outbox/index.js";
import type { PgSession } from "../pg/index.js";
import { PgAppointmentRepository } from "./appointment-store.js";
import { PgSecretRepository } from "./device-access-store.js";
import {
  PgAuthorizationRepository,
  PgExecutionRepository,
  PgMaterialFactRepository,
} from "./fact-stores.js";
import { PgIdempotencyStore } from "./idempotency-store.js";
import { PgNoteRepository } from "./note-store.js";
import { PgOrderRepository } from "./order-store.js";
import { PgPreventivePlanRepository } from "./preventive-store.js";
import { PgHistoryRepository, PgIntakeRepository, PgNumberSequence } from "./record-stores.js";
import { PgTemplateRepository } from "./template-store.js";
import { PgTimeEntryRepository } from "./time-store.js";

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
    authorizations: new PgAuthorizationRepository(session),
    executions: new PgExecutionRepository(session),
    materialFacts: new PgMaterialFactRepository(session),
    outbox: new PgOutboxStore(session, clock),
    secrets: new PgSecretRepository(session),
    templates: new PgTemplateRepository(session),
    timeEntries: new PgTimeEntryRepository(session),
    appointments: new PgAppointmentRepository(session),
    preventivePlans: new PgPreventivePlanRepository(session),
    numbers: new PgNumberSequence(session),
    history: new PgHistoryRepository(session),
    idempotency: new PgIdempotencyStore(session),
    clock,
    idGenerator,
  };
}
