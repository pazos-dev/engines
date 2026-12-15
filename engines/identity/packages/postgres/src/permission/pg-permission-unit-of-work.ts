import type { PermissionUnitOfWork } from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";

/**
 * La unidad de trabajo de la sincronizacion del catalogo (D28, D42).
 *
 * No hay `runLocked` ni `FOR UPDATE`: la sincronizacion no compite por un cupo ni por un owner, compite
 * consigo misma. Lo que compra la transaccion es que la lectura de `permission` y las escrituras del plan
 * sean el mismo instante, y el `insert` del repositorio es un upsert para que dos procesos sincronizando a
 * la vez escriban lo mismo en vez de pelearse por el primario.
 *
 * Es `PgDatabase.transaction` y nada mas: si el llamador ya abrio una transaccion, el trabajo se une a ella
 * en vez de abrir una segunda.
 */
export class PgPermissionUnitOfWork implements PermissionUnitOfWork {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  run<T>(work: () => Promise<T>): Promise<T> {
    return this.#database.transaction(work);
  }
}
