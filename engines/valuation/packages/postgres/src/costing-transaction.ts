import type { Clock, CostingTransaction, IdGenerator } from "@pazos-dev/valuation-core";
import type { PoolClient } from "pg";

import {
  createClosedPeriodRepository,
  createCostingSettingsRepository,
  createMethodConfigRepository,
} from "./costing-config.js";
import { createCostLedger } from "./costing-ledger.js";
import { createCostStateRepository } from "./costing-states.js";
import { createPgIdempotencyStore } from "./pg-idempotency-store.js";
import { createPgOutboxStore } from "./pg-outbox-store.js";
import { acquireConfigurationLock, createPgTx } from "./pg-transaction.js";

export interface CostingTransactionOptions {
  readonly client: PoolClient;
  readonly companyId: string;
  readonly clock: Clock;
  readonly idGenerator: IdGenerator;
  readonly readOnly?: boolean;
}

/** Arma la transaccion de costing con repositorios acotados al cliente, empresa y locks del run. */
export function createCostingTransaction(options: CostingTransactionOptions): CostingTransaction {
  const tx = createPgTx(options.client, options.companyId, {
    ...(options.readOnly === undefined ? {} : { readOnly: options.readOnly }),
  });
  return {
    methodConfigs: createMethodConfigRepository(tx),
    settings: createCostingSettingsRepository(tx),
    costStates: createCostStateRepository(tx),
    ledger: createCostLedger(tx),
    closedPeriods: createClosedPeriodRepository(tx),
    configurationLock: {
      acquireShared: () => acquireConfigurationLock(tx, "shared"),
      acquireExclusive: () => acquireConfigurationLock(tx, "exclusive"),
    },
    idempotency: createPgIdempotencyStore(tx),
    outbox: createPgOutboxStore(tx),
    clock: options.clock,
    idGenerator: options.idGenerator,
  };
}
