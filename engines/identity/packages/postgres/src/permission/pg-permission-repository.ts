import type {
  PermissionInsertion,
  PermissionReassignment,
  PermissionRepository,
  PermissionStatus,
  PermissionSyncPlan,
  PermissionUpdate,
  StoredPermissionRow,
} from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";
import { RecordVanishedError } from "../pg/index.js";

interface PermissionRow {
  readonly key: string;
  readonly status: PermissionStatus;
  readonly disableable: boolean;
  readonly replaces: string | null;
}

const PERMISSION_COLUMNS = "key, status, disableable, replaces";

/**
 * El espejo del catalogo en la tabla `permission` (D28, D42).
 *
 * `listStored` devuelve la tabla tal como esta y ordenada por clave: el plan ya la ordena igual, asi que
 * dos corridas sobre el mismo estado devuelven el mismo plan, y eso es lo que hace auditable la
 * sincronizacion. Una fila retirada llega con su estado y no se filtra: es el plan el que decide que
 * hacer con ella (volvio al catalogo, la reemplaza otra clave, o sigue retirada).
 *
 * `apply` escribe el plan en una transaccion y en el orden que el puerto documenta —alta, actualizacion,
 * migracion de asignaciones, retiro—, y no completa nada que el plan no diga. Las cuatro escrituras:
 *
 * - **Alta**: `insert ... on conflict (key) do update`. El upsert no es desprolijidad: dos procesos
 *   sincronizando al arrancar pueden planear el mismo `insert` a la vez, y el que llega segundo tiene que
 *   dejar la fila diciendo lo mismo en vez de morir en el `23505` del primario. El estado que escribe es
 *   `active`, porque el catalogo registra claves vigentes y nada mas.
 * - **Actualizacion**: `update ... where key = $1`, que falla con `RecordVanishedError` si no toco la fila:
 *   una fila que el plan vio y que ya no esta significa que alguien mas la borro por detras.
 * - **Migracion** (`reassign`): primero copia a la clave nueva las asignaciones de la vieja que el rol
 *   todavia no tiene (`on conflict do nothing`) y despues borra las viejas. Copiar-antes-de-borrar es lo
 *   que evita el choque del unico `(role_id, permission_key)` cuando el rol tenia **las dos** claves: en
 *   ese caso la fila vieja sobra, y la concesion no se pierde porque ya estaba en la nueva.
 * - **Retiro**: `status = 'retired'`, nunca un `DELETE` (D21). Las asignaciones de `role_permission` se
 *   quedan: dejan de conceder porque el catalogo ya no registra la clave, no porque se hayan borrado.
 *
 * El `apply` abre su propia transaccion y ademas se une a la del llamador si hay una
 * (`PgDatabase.transaction` es re-entrante), asi que media sincronizacion nunca queda escrita. Como
 * el plan es idempotente y la transaccion se deshace entera antes de reintentar, habilita el
 * reintento acotado de errores transitorios (S13/A13).
 */
export class PgPermissionRepository implements PermissionRepository {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async listStored(): Promise<readonly StoredPermissionRow[]> {
    const { rows } = await this.#database.query<PermissionRow>(
      `select ${PERMISSION_COLUMNS} from permission order by key`,
    );

    return rows.map(toStoredRow);
  }

  async apply(plan: PermissionSyncPlan): Promise<void> {
    await this.#database.transaction(
      async () => {
        for (const insertion of plan.insert) {
          await this.#insert(insertion);
        }

        for (const update of plan.update) {
          await this.#update(update);
        }

        for (const reassignment of plan.reassign) {
          await this.#reassign(reassignment);
        }

        for (const key of plan.retire) {
          await this.#retire(key);
        }
      },
      { retryTransient: { maxAttempts: 3 } },
    );
  }

  async #insert(insertion: PermissionInsertion): Promise<void> {
    await this.#database.query(
      `insert into permission (key, status, disableable, replaces)
       values ($1, 'active', $2, $3)
       on conflict (key) do update
         set status = excluded.status,
             disableable = excluded.disableable,
             replaces = excluded.replaces`,
      [insertion.key, insertion.disableable, insertion.replaces ?? null],
    );
  }

  async #update(update: PermissionUpdate): Promise<void> {
    const { rowCount } = await this.#database.query(
      `update permission set status = $2, disableable = $3, replaces = $4 where key = $1`,
      [update.key, update.status, update.disableable, update.replaces ?? null],
    );

    if ((rowCount ?? 0) !== 1) {
      throw new RecordVanishedError("permission", update.key);
    }
  }

  async #reassign({ from, to }: PermissionReassignment): Promise<void> {
    await this.#database.query(
      `insert into role_permission (company_id, role_id, permission_key)
       select company_id, role_id, $2 from role_permission where permission_key = $1
       on conflict (role_id, permission_key) do nothing`,
      [from, to],
    );

    await this.#database.query("delete from role_permission where permission_key = $1", [from]);
  }

  async #retire(key: string): Promise<void> {
    const { rowCount } = await this.#database.query(
      "update permission set status = 'retired' where key = $1",
      [key],
    );

    if ((rowCount ?? 0) !== 1) {
      throw new RecordVanishedError("permission", key);
    }
  }
}

/** Una fila sin `replaces` en la base es `null`; el plan espera que el campo no este. */
function toStoredRow(row: PermissionRow): StoredPermissionRow {
  return row.replaces === null
    ? { key: row.key, status: row.status, disableable: row.disableable }
    : {
        key: row.key,
        status: row.status,
        disableable: row.disableable,
        replaces: row.replaces,
      };
}
