import type { CompanyId, UserId, UserUnitOfWork } from "@pazos-dev/identity-core";

import type { PgDatabase } from "./database.js";
import { CompanyNotLockableError, UserNotLockableError } from "./errors.js";

/**
 * La sentencia que serializa dos logins de la misma persona (S7, L33), y la razon de existir de este
 * archivo.
 *
 * Es un `FOR NO KEY UPDATE` sobre la fila de `"user"` y **no** un `lock table`: bloquear la tabla
 * frenaria los logins de todo el mundo por uno. Lo que se bloquea es la persona, que es el bucket de
 * concurrencia de S7 —una sola sesion viva por usuario— igual que D24 bloquea el inquilino para el
 * cupo.
 *
 * La fuerza es `FOR NO KEY UPDATE` y no `FOR UPDATE` (T22, S11, S13): sigue en conflicto con
 * `FOR NO KEY UPDATE` y con `FOR UPDATE`, asi que dos escritores de la misma persona se serializan
 * igual, pero es compatible con el `FOR KEY SHARE` que PostgreSQL toma sobre la fila referenciada
 * cuando otra transaccion inserta una fila con FK a `"user"` (la auditoria de seguridad, por ejemplo).
 * Con `FOR UPDATE`, un login que despues inserta auditoria con FK a `company` y una mutacion de
 * compania que inserta auditoria con FK a `"user"` formaban el ciclo usuario -> compania vs compania
 * -> usuario (40P01). La fila del usuario no se modifica: se toma y se suelta, y nunca se toca `id`
 * ni otra columna referenciada; un flujo que cambiara la clave tendria que usar `FOR UPDATE`.
 *
 * Lo que compra el bloqueo es que el segundo login no lea la sesion viva antes de que el primero
 * commitee la suya, que es exactamente la carrera que hacia morir al que perdia en el `23505` de
 * `session_single_live_uk`.
 */
export const USER_LOCK_SQL = 'select id from "user" where id = $1 for no key update';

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
 * de llegar aca (compania -> usuario -> sesion/credencial/challenge). Esta fila usa `FOR NO KEY
 * UPDATE`, igual que `COMPANY_LOCK_SQL`, para que el `FOR KEY SHARE` de las FK de auditoria no cierre
 * el ciclo con la compania.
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

  runLockedWithCompanies<T>(
    userId: UserId,
    companyIds: readonly CompanyId[],
    work: () => Promise<T>,
  ): Promise<T> {
    return this.#database.transaction(async () => {
      const sorted = [...new Map(companyIds.map((id) => [id.value, id])).values()].toSorted(
        (left, right) => left.value.localeCompare(right.value),
      );

      for (const companyId of sorted) {
        const { rowCount } = await this.#database.query(
          "select id from company where id = $1 for no key update",
          [companyId.value],
        );

        if ((rowCount ?? 0) !== 1) {
          throw new CompanyNotLockableError(companyId.value);
        }
      }

      const { rowCount } = await this.#database.query(USER_LOCK_SQL, [userId.value]);

      if ((rowCount ?? 0) !== 1) {
        throw new UserNotLockableError(userId.value);
      }

      return work();
    });
  }
}
