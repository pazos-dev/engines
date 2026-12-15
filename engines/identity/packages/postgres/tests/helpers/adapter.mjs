import { PermissionCatalog } from "@pazos-dev/identity-core";

import {
  PgCompanyPermissionRepository,
  PgCompanyRepository,
  PgCompanyUnitOfWork,
  PgCredentialRepository,
  PgDatabase,
  PgIdentityChallengeRepository,
  PgIdempotencyStore,
  PgInvitationRepository,
  PgMembershipExistenceReader,
  PgMembershipRepository,
  PgPendingInvitationReader,
  PgRoleRepository,
  PgSeatUsageQueries,
  PgSessionRepository,
  PgUserRepository,
  PgUserUnitOfWork,
} from "../../dist/index.js";
import { PG_ERROR, expectCode } from "./database.mjs";
import { fakeTokens, uuidGenerator } from "./identity.mjs";

// El adaptador completo, con los repositorios de verdad y las dos unidades de trabajo.
//
// T15 no prueba una pieza: prueba la combinacion. Un caso de uso del core, los puertos reales y
// PostgreSQL, que es el unico lugar donde D16, D23, D24, D25 y D26 se pueden romper. Los dos puertos que
// son del host por decision (D18: el plan, y el catalogo de D28) entran como fakes funcionales, que es lo
// que el host haria: un numero y un registro de claves.

export const PASSWORD = "correct horse battery staple";

/**
 * Todo el adaptador sobre un pool ya conectado a una base descartable.
 *
 * `seats` es el `SeatLimitReader` del host (D18) y `onMembershipList` es una sonda opcional: se llama
 * **antes** de la lectura de la coleccion de membresias, que es la lectura que hacen las mutaciones de
 * ownership adentro del bloqueo de compania. Con eso la prueba puede mirar el bloqueo desde otra
 * conexion en el momento exacto en que el caso de uso lo esta usando, en vez de afirmar que existe por
 * leer el codigo.
 */
export function adapterOf(pool, { catalog, seats, onMembershipList } = {}) {
  const database = new PgDatabase(pool);
  const memberships = new PgMembershipRepository(database);

  return {
    database,
    companies: new PgCompanyRepository(database),
    users: new PgUserRepository(database),
    credentials: new PgCredentialRepository(database),
    sessions: new PgSessionRepository(database),
    challenges: new PgIdentityChallengeRepository(database),
    invitations: new PgInvitationRepository(database),
    pendingInvitations: new PgPendingInvitationReader(database),
    seatUsage: new PgSeatUsageQueries(database),
    membershipExistence: new PgMembershipExistenceReader(database),
    idempotency: new PgIdempotencyStore(database),
    memberships:
      onMembershipList === undefined
        ? memberships
        : probedMemberships(memberships, onMembershipList),
    /** El mismo repositorio sin la sonda: lo que la prueba lee fuera de una transaccion bloqueada. */
    plainMemberships: memberships,
    roles: new PgRoleRepository(database),
    companyPermissions: new PgCompanyPermissionRepository(database),
    companyWork: new PgCompanyUnitOfWork(database),
    userWork: new PgUserUnitOfWork(database),
    catalog: catalog ?? new PermissionCatalog([]),
    seats: seats ?? seatLimitReader(0),
    tokens: fakeTokens(),
    ids: uuidGenerator(),
  };
}

/**
 * El cupo del plan tal como lo entrega el host: un numero, o una funcion cuando la prueba necesita
 * moverlo (D25: el plan se reduce despues de emitir la invitacion).
 *
 * `onRead` corre adentro de la lectura, es decir adentro de la transaccion bloqueada del caso de uso.
 */
export function seatLimitReader(maxUsers, onRead) {
  return {
    async maxUsers(companyId) {
      if (onRead !== undefined) {
        await onRead(companyId.value);
      }

      return typeof maxUsers === "function" ? maxUsers() : maxUsers;
    },
  };
}

/**
 * El puerto de membresias real, con una sonda antes de `listByCompany`.
 *
 * No reemplaza la lectura: la hace el repositorio contra la base. Lo unico que agrega es el momento
 * exacto para mirar el bloqueo desde otra conexion.
 */
export function probedMemberships(repository, onList) {
  return {
    async listByCompany(companyId) {
      await onList(companyId.value);

      return repository.listByCompany(companyId);
    },
    listByUser: (userId) => repository.listByUser(userId),
    findByCompanyAndUser: (companyId, userId) => repository.findByCompanyAndUser(companyId, userId),
    findById: (companyId, membershipId) => repository.findById(companyId, membershipId),
    insert: (membership) => repository.insert(membership),
    update: (membership) => repository.update(membership),
  };
}

/**
 * Afirma que **otra** transaccion tiene la fila de la compania bloqueada, con el `nowait` que el repo ya
 * usa: si la fila no estuviera bloqueada, la sentencia pasaria y el bloqueo no existiria.
 */
export async function expectCompanyRowLocked(pool, companyId, label) {
  const client = await pool.connect();

  try {
    await expectCode(
      client.query("select id from company where id = $1 for update nowait", [companyId]),
      PG_ERROR.LOCK_NOT_AVAILABLE,
      label,
    );
  } finally {
    client.release();
  }
}
