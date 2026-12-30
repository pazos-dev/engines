import { CompanyScope } from "@pazos-dev/treasury-core";
import type { SettlementTransaction, SettlementUnitOfWork } from "@pazos-dev/treasury-core";

import {
  createSettlementTransaction,
  type SettlementTransactionOptions,
} from "../settlement/index.js";
import type { PgSession } from "./session.js";

/** Unidad de trabajo del adaptador: delega en la transaccion acotada de la sesion compartida. */
export class PgUnitOfWork implements SettlementUnitOfWork {
  readonly #session: PgSession;
  readonly #transaction: SettlementTransaction;

  constructor(session: PgSession, options: SettlementTransactionOptions = {}) {
    this.#session = session;
    this.#transaction = createSettlementTransaction(session, options);
  }

  run<T>(scope: CompanyScope, work: (tx: SettlementTransaction) => Promise<T>): Promise<T> {
    const authorized = CompanyScope.from(scope);
    return this.#session.transaction(authorized, () => work(this.#transaction));
  }

  runRead<T>(scope: CompanyScope, work: (tx: SettlementTransaction) => Promise<T>): Promise<T> {
    const authorized = CompanyScope.from(scope);
    return this.#session.readTransaction(authorized, () => work(this.#transaction));
  }
}
