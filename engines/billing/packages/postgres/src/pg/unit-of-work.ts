import type { CompanyScope, UnitOfWork } from "@pazos-dev/billing-core";

import type { PgSession } from "./session.js";

/** Unidad de trabajo del adaptador: delega en la transaccion acotada de la sesion compartida. */
export class PgUnitOfWork implements UnitOfWork {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  run<T>(scope: CompanyScope, work: () => Promise<T>): Promise<T> {
    return this.#session.transaction(scope, work);
  }
}
