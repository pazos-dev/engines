import type { CompanyId, CompanyUnitOfWork } from "@pazos-dev/identity-core";

import type { PgDatabase } from "./database.js";
import { CompanyNotLockableError } from "./errors.js";

/**
 * La sentencia que serializa el cupo y el ownership (D16, D24), y la razon de existir de este archivo.
 *
 * Es un `FOR UPDATE` sobre la fila de la compania y **no** un `lock table`: bloquear la tabla frenaria a
 * todas las companias por una mutacion de una sola. Lo que se bloquea es el inquilino, que es el bucket
 * de concurrencia que D24 define.
 */
export const COMPANY_LOCK_SQL = "select id from company where id = $1 for update";

/**
 * La unidad de trabajo por compania (D16, D24).
 *
 * El core no puede expresar el bloqueo con los repositorios: "cuenta el cupo y despues escribe" son dos
 * llamadas y una transaccion sola **no serializa** —dos transacciones leen el mismo numero y las dos
 * escriben—. Lo que serializa es este adaptador tomando `SELECT id FROM company WHERE id = $1 FOR
 * UPDATE` antes del trabajo. **Si esa sentencia desaparece, D16 y D24 dejan de existir y ningun test de
 * dominio lo nota**: por eso la prueba de `unit-of-work` mira el bloqueo de la base y no el resultado.
 *
 * `run` es atomicidad y nada mas: lo que necesita el alta de una compania (D22), donde la fila todavia
 * no existe y no hay nada que bloquear.
 *
 * `runLocked` es atomicidad **mas** el bloqueo de la compania, y es obligatorio para toda mutacion que
 * cambie el cupo o el ownership. Bloquea antes de la primera lectura del trabajo, asi que lo que el
 * trabajo lea ya nadie lo puede mover: `maxUsers` de `SeatLimitReader` y los `COUNT` de cupo
 * (`SeatUsageQueries` y `PendingInvitationReader`) se leen adentro, despues del bloqueo. Una compania
 * sin fila falla con `CompanyNotLockableError` en vez de correr sin lock, porque un `FOR UPDATE` que no
 * bloqueo nada es peor que un error.
 *
 * Orden de bloqueos (A13): compania -> usuario -> sesion/credencial/challenge. Esta fila se toma
 * antes que cualquier fila de usuario (`USER_LOCK_SQL`) y antes que sesiones, credenciales o desafios;
 * un flujo que necesite la compania y el usuario toma primero la compania y despues el usuario, nunca
 * al reves. Las escrituras de sesion/credencial/challenge no se bloquean entre si en orden invertido:
 * siempre cuelgan de la compania o del usuario que ya se tomo. Los cambios de plan del host que muevan
 * `maxUsers` tienen que leer y escribir el limite bajo este mismo lock de la fila de `company` (su
 * propia transaccion con `COMPANY_LOCK_SQL`), porque si lo hacen por fuera una mutacion de cupo puede
 * leer el limite viejo y sobreasignar asientos.
 *
 * Las dos formas hacen `rollback` cuando el trabajo tira: lo escrito antes del error no queda, que es lo
 * que hace posibles las composiciones de `Register`, `Login` y `AcceptInvitation`.
 */
export class PgCompanyUnitOfWork implements CompanyUnitOfWork {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  run<T>(work: () => Promise<T>): Promise<T> {
    return this.#database.transaction(work);
  }

  runLocked<T>(companyId: CompanyId, work: () => Promise<T>): Promise<T> {
    return this.#database.transaction(async () => {
      const { rowCount } = await this.#database.query(COMPANY_LOCK_SQL, [companyId.value]);

      if ((rowCount ?? 0) !== 1) {
        throw new CompanyNotLockableError(companyId.value);
      }

      return work();
    });
  }
}
