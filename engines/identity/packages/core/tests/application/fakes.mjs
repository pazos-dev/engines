import { CompanyId, Email, Session, SessionId, User, UserId } from "../../dist/index.js";

/**
 * Dobles funcionales de los puertos (D9): no hay mocks ni libreria de dobles.
 *
 * Cada doble es una implementacion real y barata del contrato, en memoria, con contadores de
 * llamadas para poder afirmar cuantas veces el caso de uso pide algo. El hasher y el generador de
 * tokens son transformaciones deterministas propias: ni `Buffer` ni `node:crypto`, porque el core
 * no los usa y un doble que los usara probaria otra cosa.
 */

/** Digest de 64 caracteres hexadecimales: barato, determinista y sin APIs de Node. */
function digest(text) {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;

  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b + code, 0x85ebca6b) >>> 0;
  }

  let out = "";
  for (let round = 0; round < 4; round += 1) {
    a = Math.imul(a + round + 1, 0x01000193) >>> 0;
    b = Math.imul(b ^ (round + 1), 0x85ebca6b) >>> 0;
    out += a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
  }

  return out;
}

/** Reloj que se mueve a mano: los tests no duermen (L11). */
export function createClock(initial = "2024-05-01T00:00:00.000Z") {
  let current = new Date(initial);

  return {
    now: () => new Date(current),
    advance: (milliseconds) => {
      current = new Date(current.getTime() + milliseconds);
    },
    set: (instant) => {
      current = new Date(instant);
    },
    iso: () => current.toISOString(),
  };
}

export function createIdGenerator(prefix = "id") {
  const issued = [];

  return {
    issued,
    newId() {
      const id = `${prefix}-${issued.length + 1}`;
      issued.push(id);
      return id;
    },
  };
}

/**
 * Hasher de mentira con la forma del real: el string guardado lleva el algoritmo y los parametros
 * adelante, como el que produce scrypt, asi `needsRehash` tiene algo que mirar y el formato cae
 * dentro de la forma de hash que exige el dominio.
 */
export function createPasswordHasher({
  algorithm = "scrypt",
  parameters = "N=32768,r=8,p=1",
} = {}) {
  const calls = { hash: 0, verify: 0, needsRehash: 0, decoyHash: 0 };
  const encode = (plainPassword) =>
    `${algorithm}$${parameters}$${digest(`${parameters}:${plainPassword}`)}`;

  return {
    algorithm,
    calls,
    encode,
    async hash(plainPassword) {
      calls.hash += 1;
      return encode(plainPassword);
    },
    async decoyHash() {
      calls.decoyHash += 1;
      return encode(`decoy-${calls.decoyHash}`);
    },
    async verify(plainPassword, storedHash) {
      calls.verify += 1;
      return storedHash === encode(plainPassword);
    },
    needsRehash(storedHash) {
      calls.needsRehash += 1;
      return (
        typeof storedHash !== "string" || !storedHash.startsWith(`${algorithm}$${parameters}$`)
      );
    },
  };
}

export function createTokenGenerator() {
  const calls = { issue: 0, hash: 0 };
  let issued = 0;

  const hash = async (token) => {
    calls.hash += 1;
    return `token-digest$${digest(token)}`;
  };

  return {
    calls,
    hash,
    async issue() {
      calls.issue += 1;
      issued += 1;
      const token = `token-${issued}-${digest(`issued-${issued}`)}`;
      return { token, tokenHash: await hash(token) };
    },
  };
}

export function createUserRepository(initial = []) {
  const byEmail = new Map(initial.map((user) => [user.email.value, user]));
  const byId = new Map(initial.map((user) => [user.id.value, user]));
  const calls = { findByEmail: 0, insert: 0 };
  const asked = [];

  return {
    calls,
    asked,
    size: () => byEmail.size,
    async findByEmail(email) {
      calls.findByEmail += 1;
      asked.push(email.value);
      return byEmail.get(email.value) ?? null;
    },
    async insert(user) {
      calls.insert += 1;
      const existing = byEmail.get(user.email.value);

      if (existing !== undefined) {
        return { status: "emailTaken", user: existing };
      }

      byEmail.set(user.email.value, user);
      byId.set(user.id.value, user);
      return { status: "inserted" };
    },
    byEmail: (value) => byEmail.get(value) ?? null,
    byId: (value) => byId.get(value) ?? null,
  };
}

/**
 * Unidad de trabajo de mentira: corre el trabajo en el acto y lleva la cuenta.
 *
 * En memoria no hay transaccion de verdad (D9): lo que el doble prueba es la forma —cuantas veces el
 * caso de uso abre una unidad de trabajo y a que profundidad llama cada puerto—, no el rollback, que
 * es del adaptador. `depth()` deja afirmar que las dos escrituras del alta corren adentro y que el
 * hash corre afuera.
 */
export function createUnitOfWork() {
  const calls = { run: 0 };
  let depth = 0;

  return {
    calls,
    depth: () => depth,
    async run(work) {
      calls.run += 1;
      depth += 1;

      try {
        return await work();
      } finally {
        depth -= 1;
      }
    },
  };
}

export function createCredentialRepository(initial = []) {
  const items = new Map(initial.map((credential) => [credential.userId.value, credential]));
  const calls = { save: 0 };

  return {
    calls,
    size: () => items.size,
    async save(credential) {
      calls.save += 1;
      items.set(credential.userId.value, credential);
    },
    forUser: (userId) => items.get(typeof userId === "string" ? userId : userId.value) ?? null,
  };
}

export function createSessionRepository(initial = []) {
  const items = new Map(initial.map((session) => [session.tokenHash, session]));
  const calls = { findByTokenHash: 0, findActiveByUser: 0, insert: 0 };
  const asked = [];

  return {
    calls,
    asked,
    size: () => items.size,
    async findByTokenHash(tokenHash) {
      calls.findByTokenHash += 1;
      asked.push(tokenHash);
      return items.get(tokenHash) ?? null;
    },
    async findActiveByUser(userId, now) {
      calls.findActiveByUser += 1;

      for (const session of items.values()) {
        if (session.belongsTo(userId) && session.isActiveAt(now)) {
          return session;
        }
      }

      return null;
    },
    async insert(session) {
      calls.insert += 1;
      items.set(session.tokenHash, session);
    },
  };
}

/** Usuario armado por el dominio: los tests no fabrican objetos a mano. */
export function buildUser({ id = "user-1", email = "ana@example.com", status } = {}) {
  return new User({ id: new UserId(id), email: new Email(email), status });
}

export function buildSession({
  id = "session-1",
  userId = "user-1",
  companyId = "company-1",
  tokenHash,
  issuedAt = new Date("2024-05-01T00:00:00.000Z"),
  expiresAt = new Date(issuedAt.getTime() + 12 * 60 * 60 * 1000),
  absoluteExpiresAt = new Date(issuedAt.getTime() + 7 * 24 * 60 * 60 * 1000),
  revokedAt,
} = {}) {
  return new Session({
    id: new SessionId(id),
    userId: new UserId(userId),
    companyId: new CompanyId(companyId),
    tokenHash,
    issuedAt,
    expiresAt,
    absoluteExpiresAt,
    revokedAt,
  });
}
