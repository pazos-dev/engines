import { createHash, randomUUID } from "node:crypto";

import {
  CompanyId,
  Email,
  Membership,
  MembershipId,
  RoleId,
  Session,
  SessionId,
  Slug,
  UserId,
} from "@pazos-dev/identity-core";

// Los "given" de las pruebas: filas sembradas por SQL directo y fakes funcionales de los puertos del
// host. Nada de dobles de los repositorios: lo que se prueba es justamente el adaptador.

export const uuid = () => randomUUID();

export const PASSWORD_HASH = `scrypt$N=32768,r=8,p=1$${"a".repeat(64)}`;

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const SESSION_MAX_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

/** El instante base de las pruebas: el reloj lo aporta el core, nunca la base. */
export const T0 = new Date("2026-05-01T12:00:00.000Z");

export const at = (offsetMs) => new Date(T0.getTime() + offsetMs);

/** Un `Promise` con su `resolve` afuera: es como se sostiene una transaccion abierta a proposito. */
export function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

export const pause = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

/** Si `promise` se resolvio antes del plazo: es como se afirma que algo **no** paso todavia. */
export function settlesWithin(promise, milliseconds = 500) {
  return Promise.race([promise.then(() => true), pause(milliseconds).then(() => false)]);
}

export const fixedClock = (instant = T0) => ({ now: () => new Date(instant) });

/** Un reloj que devuelve un instante invalido: la falla que el dominio del core rechaza. */
export const brokenClock = () => ({ now: () => new Date(Number.NaN) });

export const uuidGenerator = () => ({ newId: () => randomUUID() });

export function fakeHasher() {
  return {
    algorithm: "scrypt",
    hash: async (_plainPassword) => PASSWORD_HASH,
    verify: async (plainPassword) => plainPassword === "correct horse battery staple",
    needsRehash: () => false,
  };
}

function hashOf(token) {
  return `sha256:${createHash("sha256").update(token).digest("hex")}`;
}

export function fakeTokens() {
  return {
    async issue() {
      const token = `identity-token-${randomUUID()}`;

      return { token, tokenHash: hashOf(token) };
    },
    async hash(token) {
      return hashOf(token);
    },
  };
}

/** Una membresia armada con la forma del dominio: es el `given` de las pruebas de cupo y ownership. */
export function membershipOf({ id = uuid(), companyId, userId, status, roleIds = [] }) {
  return new Membership({
    id: new MembershipId(id),
    companyId: new CompanyId(companyId),
    userId: new UserId(userId),
    ...(status === undefined ? {} : { status }),
    roleIds: roleIds.map((roleId) => new RoleId(roleId)),
  });
}

export function sessionOf({
  id = uuid(),
  userId,
  companyId,
  tokenHash,
  issuedAt = T0,
  expiresAt = at(SESSION_TTL_MS),
  absoluteExpiresAt = at(SESSION_MAX_LIFETIME_MS),
  revokedAt,
  deviceLabel,
}) {
  return new Session({
    id: new SessionId(id),
    userId: new UserId(userId),
    companyId: new CompanyId(companyId),
    tokenHash,
    issuedAt,
    expiresAt,
    absoluteExpiresAt,
    ...(revokedAt === undefined ? {} : { revokedAt }),
    ...(deviceLabel === undefined ? {} : { deviceLabel }),
  });
}

export const companyIdOf = (value) => new CompanyId(value);
export const userIdOf = (value) => new UserId(value);
export const emailOf = (value) => new Email(value);
export const slugOf = (value) => new Slug(value);
export const roleIdOf = (value) => new RoleId(value);
export const membershipIdOf = (value) => new MembershipId(value);

export async function seedCompany(pool, { id = uuid(), name = "Acme", slug = "acme" } = {}) {
  await pool.query("insert into company (id, name, slug) values ($1, $2, $3)", [id, name, slug]);

  return { id, name, slug };
}

export async function seedUser(
  pool,
  { id = uuid(), email = "ana@example.com", emailVerifiedAt = T0, companyId } = {},
) {
  await pool.query(`insert into "user" (id, email, email_verified_at) values ($1, $2, $3)`, [
    id,
    email,
    emailVerifiedAt,
  ]);

  if (companyId !== undefined) {
    await seedMembership(pool, { companyId, userId: id });
  }

  return { id, email };
}

/** Una membresía mínima para satisfacer la FK compuesta de la sesión (S14). */
export async function seedMembership(
  pool,
  { id = uuid(), companyId, userId, status = "active" } = {},
) {
  await pool.query(
    "insert into membership (id, company_id, user_id, status) values ($1, $2, $3, $4)",
    [id, companyId, userId, status],
  );

  return { id, companyId, userId, status };
}

export async function seedCredential(pool, { userId, passwordHash = PASSWORD_HASH } = {}) {
  await pool.query(
    "insert into credential (user_id, password_hash, algorithm) values ($1, $2, 'scrypt')",
    [userId, passwordHash],
  );
}

export async function seedRole(
  pool,
  { id = uuid(), companyId, name = "Owner", isSystem = false, permissionKeys = [] } = {},
) {
  await pool.query("insert into role (id, company_id, name, is_system) values ($1, $2, $3, $4)", [
    id,
    companyId,
    name,
    isSystem,
  ]);

  for (const key of permissionKeys) {
    await pool.query(
      "insert into role_permission (company_id, role_id, permission_key) values ($1, $2, $3)",
      [companyId, id, key],
    );
  }

  return { id, companyId, name };
}

export async function seedPermission(pool, key) {
  await pool.query("insert into permission (key) values ($1)", [key]);
}

export async function countRows(pool, table) {
  const { rows } = await pool.query(`select count(*)::int as count from "${table}"`);

  return rows[0].count;
}

export async function countWhere(pool, table, where, values) {
  const { rows } = await pool.query(
    `select count(*)::int as count from "${table}" where ${where}`,
    values,
  );

  return rows[0].count;
}
