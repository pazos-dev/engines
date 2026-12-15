import type { UserId, UserUnitOfWork } from "@pazos-dev/identity-core";

import type { PgDatabase } from "./database.js";
import { UserNotLockableError } from "./errors.js";

/**
 * La sentencia que serializa dos logins de la misma persona (S7, L33), y la razon de existir de este
 * archivo.
 *
 * Es un `FOR UPDATE` sobre la fila de `"user"` y **no** un `lock table`: bloquear la tabla frenaria los
 * logins de todo el mundo por uno. Lo que se bloquea es la persona, que es el bucket de concurrencia de
 * S7 —una sola sesion viva por usuario— igual que D24 bloquea el inquilino para el cupo.
 *
 * La fila del usuario no se modifica: se toma y se suelta. Lo que compra el bloqueo es que el segundo
 * login no lea la sesion viva antes de que el primero commitee la suya, que es exactamente la carrera que
 * hacia morir al que perdia en el `23505` de `session_single_live_uk`.
 */
export const USER_LOCK_SQL = 'select id from "user" where id = $1 for update';

/**
 * La unidad de trabajo por usuario (S7, L33).
 *
 * `runLocked` es atomicidad **mas** el bloqueo de la persona: abre la transaccion, toma `USER_LOCK_SQL` y
 * recien entonces corre el trabajo. Si esa sentencia desaparece, S7 sigue diciendo "una sola sesion viva"
 * y ningun test de dominio lo nota —el resultado es el mismo sin concurrencia—, pero dos logins
 * simultaneos vuelven a chocar contra el unico parcial: por eso las pruebas de este archivo miran la base
 * y no el resultado.
 *
 * Un usuario sin fila falla con `UserNotLockableError` en vez de correr sin lock. El rollback lo hace
 * `PgDatabase.transaction`, igual que con la compania.
 *
 * Orden de bloqueos (A13): el usuario va despues de la compania y antes de sesion, credencial o
 * desafio. `ChangePassword` y `Login` toman esta fila primero y despues escriben credencial/sesiones
 * dentro de la misma transaccion; un flujo que tambien bloquee una compania tiene que tomarla antes
 * de llegar aca (compania -> usuario -> sesion/credencial/challenge).
 */
export class PgUserUnitOfWork implements UserUnitOfWork {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  run<T>(work: () => Promise<T>): Promise<T> {
    return this.#database.transaction(work);
  }

  runLocked<T>(userId: UserId, work: () => Promise<T>): Promise<T> {
    return this.#database.transaction(async () => {
      const { rowCount } = await this.#database.query(USER_LOCK_SQL, [userId.value]);

      if ((rowCount ?? 0) !== 1) {
        throw new UserNotLockableError(userId.value);
      }

      return work();
    });
  }
}
