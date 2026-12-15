import type { MaintenanceBatch, MaintenanceStore } from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";

/**
 * Borra por ctid: la subconsulta elige una tanda acotada y el delete exterior elimina exactamente
 * esas filas. El limite va por parametro y cada llamada corre en su propia transaccion.
 */
const PURGE_ENDED_SESSIONS_SQL = `delete from session
 where ctid in (
   select s.ctid
     from session s
    where least(s.expires_at, s.absolute_expires_at, s.revoked_at, s.closed_at) < $1
    order by least(s.expires_at, s.absolute_expires_at, s.revoked_at, s.closed_at), s.id
    limit $2::int
 )`;

const PURGE_EXPIRED_INVITATIONS_SQL = `delete from invitation
 where ctid in (
   select i.ctid
     from invitation i
    where coalesce(i.accepted_at, i.revoked_at, i.expires_at) < $1
    order by coalesce(i.accepted_at, i.revoked_at, i.expires_at), i.id
    limit $2::int
 )`;

const PURGE_CONSUMED_CHALLENGES_SQL = `delete from identity_challenge
 where ctid in (
   select c.ctid
     from identity_challenge c
    where least(c.expires_at, c.consumed_at) < $1
    order by least(c.expires_at, c.consumed_at), c.token_hash, c.purpose
    limit $2::int
 )`;

const PURGE_EXPIRED_IDEMPOTENCY_KEYS_SQL = `delete from idempotency_key
 where ctid in (
   select k.ctid
     from idempotency_key k
    where k.expires_at < $1
    order by k.expires_at, k.id
    limit $2::int
 )`;

const PRUNE_SECURITY_AUDIT_SQL = `delete from security_audit
 where ctid in (
   select a.ctid
     from security_audit a
    where a.occurred_at < $1
    order by a.occurred_at, a.id
    limit $2::int
 )`;

const PURGE_DELETED_CREDENTIALS_SQL = `delete from credential
 where ctid in (
   select c.ctid
     from credential c
     join "user" u on u.id = c.user_id
    where u.status = 'deleted'
    order by c.user_id
    limit $1::int
 )`;

const PURGE_DELETED_CHALLENGES_SQL = `delete from identity_challenge
 where ctid in (
   select c.ctid
     from identity_challenge c
     join "user" u on u.id = c.user_id
    where u.status = 'deleted'
    order by c.user_id, c.token_hash, c.purpose
    limit $1::int
 )`;

const PURGE_DELETED_SESSIONS_SQL = `delete from session
 where ctid in (
   select s.ctid
     from session s
     join "user" u on u.id = s.user_id
    where u.status = 'deleted'
    order by s.user_id, s.id
    limit $1::int
 )`;

const DELETED_SECRET_DELETES = [
  PURGE_DELETED_CREDENTIALS_SQL,
  PURGE_DELETED_CHALLENGES_SQL,
  PURGE_DELETED_SESSIONS_SQL,
] as const;

/**
 * Adaptador PostgreSQL de los barridos de mantenimiento (S15, A14).
 *
 * Cada llamada ejecuta un lote acotado, parametrizado y transaccional: borra a lo sumo el limite
 * pedido y devuelve cuantas filas borro, sin leer ni devolver contenido. La sesion, invitacion y
 * desafio comparan el instante terminal efectivo contra el corte que calculo el core; la auditoria
 * poda por `occurred_at`; las claves de idempotencia usan su indice de vencimiento existente.
 *
 * La purga de cuentas dadas de baja reparte el mismo tope entre credenciales, desafios y sesiones
 * de usuarios con estado `deleted`: esas filas guardan secretos y se borran todas, incluidas las
 * sesiones vivas. La fila anonimizada del usuario y su historial de membresias no se tocan (D41).
 */
export class PgMaintenanceStore implements MaintenanceStore {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  purgeEndedSessions(batch: MaintenanceBatch): Promise<number> {
    return this.#deleteBatch(PURGE_ENDED_SESSIONS_SQL, [batch.cutoff, batch.limit]);
  }

  purgeExpiredInvitations(batch: MaintenanceBatch): Promise<number> {
    return this.#deleteBatch(PURGE_EXPIRED_INVITATIONS_SQL, [batch.cutoff, batch.limit]);
  }

  purgeConsumedChallenges(batch: MaintenanceBatch): Promise<number> {
    return this.#deleteBatch(PURGE_CONSUMED_CHALLENGES_SQL, [batch.cutoff, batch.limit]);
  }

  purgeExpiredIdempotencyKeys(batch: MaintenanceBatch): Promise<number> {
    return this.#deleteBatch(PURGE_EXPIRED_IDEMPOTENCY_KEYS_SQL, [batch.cutoff, batch.limit]);
  }

  pruneSecurityAudit(batch: MaintenanceBatch): Promise<number> {
    return this.#deleteBatch(PRUNE_SECURITY_AUDIT_SQL, [batch.cutoff, batch.limit]);
  }

  async purgeDeletedAccountSecrets(limit: number): Promise<number> {
    return this.#database.transaction(async () => {
      let remaining = limit;
      let deleted = 0;

      for (const sql of DELETED_SECRET_DELETES) {
        if (remaining <= 0) break;

        const { rowCount } = await this.#database.query(sql, [remaining]);
        const count = rowCount ?? 0;

        deleted += count;
        remaining -= count;
      }

      return deleted;
    });
  }

  async #deleteBatch(sql: string, values: readonly unknown[]): Promise<number> {
    return this.#database.transaction(async () => {
      const { rowCount } = await this.#database.query(sql, [...values]);

      return rowCount ?? 0;
    });
  }
}
