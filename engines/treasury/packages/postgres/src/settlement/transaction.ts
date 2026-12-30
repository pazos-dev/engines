import { randomUUID } from "node:crypto";

import type { SettlementTransaction, Clock, IdGenerator } from "@pazos-dev/treasury-core";

import type { PgSession } from "../pg/index.js";
import { PgAccountRepository } from "./account-store.js";
import { PgAllocationRepository } from "./allocation-store.js";
import { PgCancellationRepository } from "./cancellation-store.js";
import { PgIdempotencyStore } from "./idempotency-store.js";
import { PgOutboxStore } from "./outbox-store.js";
import { PgPaymentRepository } from "./payment-store.js";
import { PgReceiptRepository } from "./receipt-store.js";
import { PgReconciliationRepository } from "./reconciliation-store.js";

const DEFAULT_CLOCK: Clock = { now: () => new Date() };
const DEFAULT_ID_GENERATOR: IdGenerator = { newId: () => randomUUID() };

export interface SettlementTransactionOptions {
  readonly clock?: Clock | undefined;
  readonly idGenerator?: IdGenerator | undefined;
}

/** Arma la transaccion de settlement sobre una sesion activa con el ambito ya fijado. */
export function createSettlementTransaction(
  session: PgSession,
  options: SettlementTransactionOptions = {},
): SettlementTransaction {
  return {
    accounts: new PgAccountRepository(session),
    payments: new PgPaymentRepository(session),
    receipts: new PgReceiptRepository(session),
    allocations: new PgAllocationRepository(session),
    cancellations: new PgCancellationRepository(session),
    reconciliations: new PgReconciliationRepository(session),
    idempotency: new PgIdempotencyStore(session),
    outbox: new PgOutboxStore(session),
    clock: options.clock ?? DEFAULT_CLOCK,
    idGenerator: options.idGenerator ?? DEFAULT_ID_GENERATOR,
  };
}
