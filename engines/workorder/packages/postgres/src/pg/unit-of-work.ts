import { CompanyScope } from "@pazos-dev/workorder-core";
import type { WorkOrderTransaction, WorkOrderUnitOfWork } from "@pazos-dev/workorder-core";

import { createWorkOrderTransaction, type TransactionOptions } from "../orders/index.js";
import type { PgSession } from "./session.js";

/** Unidad de trabajo del adaptador: delega en la transaccion acotada de la sesion compartida. */
export class PgUnitOfWork implements WorkOrderUnitOfWork {
  readonly #session: PgSession;
  readonly #transaction: WorkOrderTransaction;

  constructor(session: PgSession, options: TransactionOptions) {
    this.#session = session;
    this.#transaction = createWorkOrderTransaction(session, options);
  }

  run<T>(scope: CompanyScope, work: (tx: WorkOrderTransaction) => Promise<T>): Promise<T> {
    return this.#session.transaction(CompanyScope.from(scope), () => work(this.#transaction));
  }

  runRead<T>(scope: CompanyScope, work: (tx: WorkOrderTransaction) => Promise<T>): Promise<T> {
    return this.#session.readTransaction(CompanyScope.from(scope), () => work(this.#transaction));
  }
}
