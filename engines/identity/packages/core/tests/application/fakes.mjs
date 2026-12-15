import { AsyncLocalStorage } from "node:async_hooks";

import {
  CompanyId,
  Credential,
  Email,
  LockoutRules,
  Membership,
  MembershipId,
  resolveSessionPage,
  Session,
  SessionId,
  User,
  UserId,
} from "../../dist/index.js";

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
    /**
     * Verifica leyendo el algoritmo y los parametros del hash guardado, como el scrypt real: un
     * hash viejo se acepta y despues `needsRehash` dice que hay que rehacerlo (D38).
     */
    async verify(plainPassword, storedHash) {
      calls.verify += 1;

      if (typeof storedHash !== "string") {
        return false;
      }

      const parts = storedHash.split("$");
      if (parts.length !== 3) {
        return false;
      }

      const storedDigest = parts[2];
      const computed = digest(`${parts[1]}:${plainPassword}`);

      // Sin cortar en la primera diferencia: el puerto real compara en tiempo constante.
      let difference = computed.length ^ storedDigest.length;
      for (let index = 0; index < computed.length; index += 1) {
        difference |= computed.charCodeAt(index) ^ (storedDigest.charCodeAt(index) || 0);
      }

      return difference === 0;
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

function replaceMap(target, source) {
  target.clear();

  for (const [key, value] of source) {
    target.set(key, value);
  }
}

export function createUserRepository(initial = [], { journal, settings = new Map() } = {}) {
  const byEmail = new Map(initial.map((user) => [user.email.value, user]));
  const byId = new Map(initial.map((user) => [user.id.value, user]));
  const settingsById = new Map(settings);
  const calls = {
    findByEmail: 0,
    findById: 0,
    findSettings: 0,
    insert: 0,
    update: 0,
    updateSettings: 0,
  };
  const asked = [];
  const note = (entry) => journal?.push(entry);

  return {
    calls,
    asked,
    snapshot: () => ({ byEmail: new Map(byEmail), byId: new Map(byId) }),
    restore: (saved) => {
      replaceMap(byEmail, saved.byEmail);
      replaceMap(byId, saved.byId);
    },
    size: () => byEmail.size,
    async findByEmail(email) {
      calls.findByEmail += 1;
      asked.push(email.value);
      return byEmail.get(email.value) ?? null;
    },
    async findById(userId) {
      calls.findById += 1;
      return byId.get(userId.value) ?? null;
    },
    async findSettings(userId) {
      calls.findSettings += 1;
      note("user.findSettings");
      return settingsById.get(userId.value) ?? null;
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
    /** Reemplaza por id, como el adaptador: actualizar a alguien que no esta no lo crea. */
    async update(user) {
      calls.update += 1;

      const previous = byId.get(user.id.value);

      if (previous === undefined) {
        return;
      }

      if (previous.email.value !== user.email.value) {
        byEmail.delete(previous.email.value);
      }

      byEmail.set(user.email.value, user);
      byId.set(user.id.value, user);
    },
    async updateSettings(userId, nextSettings) {
      note("user.updateSettings");
      calls.updateSettings += 1;
      settingsById.set(userId.value, nextSettings);
    },
    byEmail: (value) => byEmail.get(value) ?? null,
    byId: (value) => byId.get(value) ?? null,
    settingsOf: (value) =>
      settingsById.get(typeof value === "string" ? value : value.value) ?? null,
  };
}

/**
 * Unidad de trabajo de mentira: corre el trabajo en el acto y lleva la cuenta.
 *
 * En memoria no hay transaccion de verdad (D9): lo que el doble prueba es la forma —cuantas veces el
 * caso de uso abre una unidad de trabajo y a que profundidad llama cada puerto—, no el rollback, que
 * es del adaptador. `depth()` deja afirmar que las dos escrituras del alta corren adentro y que el
 * hash corre afuera.
 *
 * `runLocked` es el mismo doble con el bloqueo por usuario de S4: en memoria no hay `FOR UPDATE`, asi
 * que lo que se puede afirmar es que el caso de uso lo pidio, por que usuario y en que orden respecto
 * de cada lectura. `locked` guarda los ids pedidos, en orden.
 */
export function createUnitOfWork() {
  const calls = { run: 0, runLocked: 0 };
  const locked = [];
  let depth = 0;

  const enter = async (work) => {
    depth += 1;

    try {
      return await work();
    } finally {
      depth -= 1;
    }
  };

  return {
    calls,
    locked,
    depth: () => depth,
    async run(work) {
      calls.run += 1;
      return enter(work);
    },
    async runLocked(userId, work) {
      calls.runLocked += 1;
      locked.push(typeof userId === "string" ? userId : userId.value);
      return enter(work);
    },
    async runLockedWithCompanies(userId, _companyIds, work) {
      calls.runLocked += 1;
      locked.push(typeof userId === "string" ? userId : userId.value);
      return enter(work);
    },
  };
}

/**
 * Credenciales en memoria, con la carrera de S4 a pedido.
 *
 * `swapAfterFirstRead` reemplaza la fila **despues** de la primera lectura de cada usuario: la
 * primera llamada sigue devolviendo la copia vieja —la que el caso de uso ya tiene en la mano— y las
 * siguientes devuelven la nueva. Es la forma barata de simular que otra escritura gano la carrera
 * entre la lectura de afuera del bloqueo y la de adentro, sin dormir y sin hilos (L11).
 */
export function createCredentialRepository(initial = [], { swapAfterFirstRead = null } = {}) {
  const items = new Map(initial.map((credential) => [credential.userId.value, credential]));
  const calls = { findByUserId: 0, save: 0, recordFailedAttempt: 0, resetLockout: 0 };
  const reads = new Map();
  const policies = [];
  const keyOf = (userId) => (typeof userId === "string" ? userId : userId.value);
  const stored = (userId) => items.get(keyOf(userId));

  return {
    calls,
    policies,
    size: () => items.size,
    async findByUserId(userId) {
      calls.findByUserId += 1;

      const key = userId.value;
      const seen = (reads.get(key) ?? 0) + 1;
      reads.set(key, seen);

      const current = items.get(key) ?? null;

      if (swapAfterFirstRead !== null && seen === 1) {
        const replacement = swapAfterFirstRead(current);

        if (replacement === null) {
          items.delete(key);
        } else {
          items.set(key, replacement);
        }
      }

      return current;
    },
    async save(credential) {
      calls.save += 1;
      items.set(credential.userId.value, credential);
    },
    /**
     * El contador de D34 en memoria: aplica la misma regla que el dominio y guarda el estado nuevo,
     * como el `update ... returning` del adaptador. `LockoutRules` es el unico dueno de la formula; un
     * doble que la copiara probaria la copia.
     */
    async recordFailedAttempt(userId, now, policy) {
      calls.recordFailedAttempt += 1;
      policies.push(policy);
      const credential = stored(userId);

      if (credential === undefined) {
        throw new Error(`the fake has no credential for ${keyOf(userId)}`);
      }

      const next = LockoutRules.nextState(policy, credential, now);
      items.set(credential.userId.value, credential.withLockoutState(next));

      return next;
    },
    async resetLockout(userId) {
      calls.resetLockout += 1;
      const credential = stored(userId);

      if (credential !== undefined) {
        items.set(credential.userId.value, credential.withLockoutState({ failedAttempts: 0 }));
      }
    },
    /** El estado guardado de D34, para afirmarlo sin mirar el objeto credencial entero. */
    lockoutOf: (userId) => {
      const credential = stored(userId);

      return credential === undefined
        ? null
        : { failedAttempts: credential.failedAttempts, lockedUntil: credential.lockedUntil };
    },
    forUser: (userId) => stored(userId) ?? null,
    snapshot: () => ({ items: new Map(items), reads: new Map(reads) }),
    restore: (saved) => {
      replaceMap(items, saved.items);
      replaceMap(reads, saved.reads);
    },
  };
}

/**
 * El barrido del doble, con una decision de forma que conviene leer: **no** escribe `revokedAt`.
 *
 * En la base, cerrar y revocar son dos columnas distintas (L33) y una sesion cerrada no esta revocada. El
 * agregado `Session` no tiene ese estado, asi que un doble que escribiera `revokedAt` estaria contando que
 * alguien revoco —que es justo la mentira que L33 deshace—. Lo unico que el doble necesita es dejar de
 * reportar la fila como viva, y eso ya lo hace `isActiveAt` por fecha: la sesion vencida nunca fue una
 * sesion viva para el dominio. Por eso el barrido solo anota el id y la prueba mira `closed`.
 */

/**
 * Sesiones en memoria. La clave es el id y no el hash: rotar cambia el hash y la sesion sigue
 * siendo la misma fila (S7), asi que el doble tiene que reemplazar por id igual que el adaptador.
 *
 * Las dos escrituras de una fila guardada son las estrechas del puerto (S3) y el doble las cumple al
 * pie de la letra, porque es el unico lugar donde una prueba puede ver que columnas se movieron:
 *
 * - `revoke(id, now)` contesta `false` —sin escribir— si no hay fila o si la fila no esta viva en
 *   `now` (revocada, vencida o con el tope absoluto gastado), y cuando contesta `true` guarda la
 *   revocacion derivada de la fila **guardada**: solo `revoked_at` cambia, el resto queda igual.
 * - `rotate(previousTokenHash, rotated)` contesta `false` —sin escribir— si no hay fila, si el
 *   `token_hash` guardado ya no es el esperado o si la fila no esta viva en el instante de la
 *   rotacion, y cuando contesta `true` mueve solo el hash, la emision y la ventana: el usuario, la
 *   compania y el tope absoluto salen de la fila, nunca de la copia del llamador.
 *
 * `journal` guarda las escrituras en el orden en que el caso de uso las pidio, que es lo unico que
 * distingue "libero el lugar antes de insertar" de "inserto y despues se acordo".
 * Se le puede pasar uno compartido (`createSessionRepository(sessions, journal)`) para ver ese orden
 * intercalado con el bloqueo del usuario, que es como se prueba que la reescritura corre adentro (L33).
 */
export function createSessionRepository(initial = [], sharedJournal) {
  const items = new Map(initial.map((session) => [session.id.value, session]));
  const calls = {
    findByTokenHash: 0,
    findActiveByUser: 0,
    listActiveByUser: 0,
    listRevocableByUser: 0,
    countLiveByUser: 0,
    closeExpiredByUser: 0,
    insert: 0,
    revoke: 0,
    revokeByCompanyAndUser: 0,
    revokeByCompany: 0,
    moveCompany: 0,
    rotate: 0,
  };
  const asked = [];
  const journal = sharedJournal ?? [];
  const closed = [];

  return {
    calls,
    asked,
    journal,
    closed,
    size: () => items.size,
    all: () => [...items.values()],
    byId: (value) => items.get(typeof value === "string" ? value : value.value) ?? null,
    snapshot: () => ({ items: new Map(items), closed: [...closed] }),
    restore: (saved) => {
      replaceMap(items, saved.items);
      closed.length = 0;
      closed.push(...saved.closed);
    },
    async findByTokenHash(tokenHash) {
      calls.findByTokenHash += 1;
      asked.push(tokenHash);

      for (const session of items.values()) {
        if (session.tokenHash === tokenHash) {
          return session;
        }
      }

      return null;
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
    /**
     * Con pagina, el doble ordena y corta como el adaptador: el caso de uso no puede arreglar una
     * seleccion de pagina que ya llego mal. Sin pagina conserva la lectura interna completa.
     */
    async listActiveByUser(userId, now, page) {
      calls.listActiveByUser += 1;
      const live = [...items.values()].filter(
        (session) => session.belongsTo(userId) && session.isActiveAt(now),
      );

      if (page === undefined) {
        return live;
      }

      const ordered = live.toSorted((left, right) => {
        const issued = right.issuedAt.getTime() - left.issuedAt.getTime();

        return issued !== 0 ? issued : right.id.value.localeCompare(left.id.value);
      });
      const resolved = resolveSessionPage(page);

      return ordered.slice(resolved.offset, resolved.offset + resolved.limit);
    },
    async countLiveByUser(userId, now) {
      calls.countLiveByUser += 1;

      return [...items.values()].filter(
        (session) => session.belongsTo(userId) && session.isActiveAt(now),
      ).length;
    },
    async listRevocableByUser(userId, now) {
      calls.listRevocableByUser += 1;

      return [...items.values()].filter(
        (session) => session.belongsTo(userId) && !session.isRevoked && !session.isExpiredAt(now),
      );
    },
    /**
     * Cierra las sesiones vencidas y sin revocar de un usuario y dice cuantas cerro. Cierra, no
     * revoca: nadie decidio terminarlas, se terminaron, y por eso el instante que queda escrito es
    /**
     * Cierra las sesiones vencidas y sin revocar de un usuario y dice cuantas cerro. Cerrar no es
     * revocar: la fila no se toca, porque el agregado no puede representar el cierre (ver la nota de
     * arriba de este bloque). El instante en que de verdad terminaron en la base lo escribe el adaptador
     * —el primero de los dos plazos— y es lo que prueban las pruebas del paquete postgres.
     */
    async closeExpiredByUser(userId, now) {
      calls.closeExpiredByUser += 1;
      journal.push("closeExpiredByUser");

      let freed = 0;
      for (const [id, session] of items) {
        if (
          !session.belongsTo(userId) ||
          !session.isExpiredAt(now) ||
          session.revokedAt !== undefined
        ) {
          continue;
        }

        closed.push(id);
        freed += 1;
      }

      return freed;
    },
    async insert(session) {
      calls.insert += 1;
      journal.push("insert");
      items.set(session.id.value, session);
    },
    async revoke(sessionId, now) {
      calls.revoke += 1;
      journal.push("revoke");
      const id = typeof sessionId === "string" ? sessionId : sessionId.value;
      const stored = items.get(id);

      // La guarda es la vida de la fila guardada, no la de la copia del llamador (S3). Una
      // sesion emitida por delante del reloj sigue siendo revocable: el corte de emision es de las
      // lecturas vivas, no de la revocacion.
      if (stored === undefined || stored.isRevoked || stored.isExpiredAt(now)) {
        return false;
      }

      // Derivada de la fila guardada: lo unico distinto es `revoked_at`.
      items.set(id, stored.revoke(now));

      return true;
    },
    async revokeByCompanyAndUser(companyId, userId, now) {
      calls.revokeByCompanyAndUser += 1;
      journal.push("revokeByCompanyAndUser");

      return [...items.values()]
        .filter(
          (session) =>
            session.companyId.value === companyId.value &&
            session.belongsTo(userId) &&
            !session.isRevoked &&
            !session.isExpiredAt(now),
        )
        .map((session) => {
          const revoked = session.revoke(now);
          items.set(session.id.value, revoked);
          return revoked;
        });
    },
    async revokeByCompany(companyId, now) {
      calls.revokeByCompany += 1;
      journal.push("revokeByCompany");

      return [...items.values()]
        .filter(
          (session) =>
            session.companyId.value === companyId.value &&
            !session.isRevoked &&
            !session.isExpiredAt(now),
        )
        .map((session) => {
          const revoked = session.revoke(now);
          items.set(session.id.value, revoked);
          return revoked;
        });
    },
    async moveCompany(sessionId, previousTokenHash, companyId, now) {
      calls.moveCompany += 1;
      journal.push("moveCompany");
      const id = typeof sessionId === "string" ? sessionId : sessionId.value;
      const stored = items.get(id);

      if (
        stored === undefined ||
        stored.tokenHash !== previousTokenHash ||
        !stored.isActiveAt(now)
      ) {
        return false;
      }

      items.set(
        id,
        Session.rehydrate({
          id: stored.id,
          userId: stored.userId,
          companyId,
          tokenHash: stored.tokenHash,
          issuedAt: stored.issuedAt,
          expiresAt: stored.expiresAt,
          absoluteExpiresAt: stored.absoluteExpiresAt,
          revokedAt: stored.revokedAt,
          ...(stored.deviceLabel === undefined ? {} : { deviceLabel: stored.deviceLabel }),
        }),
      );

      return true;
    },
    async rotate(previousTokenHash, rotated) {
      calls.rotate += 1;
      const stored = items.get(rotated.id.value);

      if (stored === undefined || stored.tokenHash !== previousTokenHash) {
        return false;
      }

      if (stored.isRevoked || stored.isExpiredAt(rotated.issuedAt)) {
        return false;
      }

      // Solo el hash, la emision y la ventana salen de la copia; el resto es la fila guardada.
      items.set(
        stored.id.value,
        Session.rehydrate({
          id: stored.id,
          userId: stored.userId,
          companyId: stored.companyId,
          tokenHash: rotated.tokenHash,
          issuedAt: rotated.issuedAt,
          expiresAt: rotated.expiresAt,
          absoluteExpiresAt: stored.absoluteExpiresAt,
          revokedAt: stored.revokedAt,
          ...(stored.deviceLabel === undefined ? {} : { deviceLabel: stored.deviceLabel }),
        }),
      );

      return true;
    },
  };
}

/** Usuario armado por el dominio: los tests no fabrican objetos a mano. */
export function buildUser({
  id = "user-1",
  email = "ana@example.com",
  status,
  emailVerifiedAt,
} = {}) {
  return new User({ id: new UserId(id), email: new Email(email), status, emailVerifiedAt });
}

/** Membresia armada por el dominio (S14): sin `status` el agregado la completa con `active`. */
export function buildMembership({
  id = "membership-1",
  userId = "user-1",
  companyId = "company-1",
  status,
  roleIds = [],
} = {}) {
  return new Membership({
    id: new MembershipId(id),
    userId: new UserId(userId),
    companyId: new CompanyId(companyId),
    status,
    roleIds,
  });
}

/**
 * Membresias por (compania, usuario): lo que el login necesita para exigir pertenencia (S14).
 *
 * Devuelve la membresia tal como esta guardada, con su estado: quien decide si sirve es el caso de
 * uso, porque "suspendida" es un hecho guardado y no una fila ausente.
 */
export function createMembershipReader(initial = []) {
  const items = new Map(initial.map((membership) => [membershipKey(membership), membership]));
  const calls = { findByUserAndCompany: 0 };
  const asked = [];

  return {
    calls,
    asked,
    size: () => items.size,
    async findByUserAndCompany(companyId, userId) {
      calls.findByUserAndCompany += 1;
      asked.push(`${companyId.value}/${userId.value}`);

      return items.get(`${companyId.value}/${userId.value}`) ?? null;
    },
    put: (membership) => items.set(membershipKey(membership), membership),
  };
}

function membershipKey(membership) {
  return `${membership.companyId.value}/${membership.userId.value}`;
}

export function buildCredential({
  userId = "user-1",
  passwordHash,
  algorithm,
  updatedAt = new Date("2024-05-01T00:00:00.000Z"),
  failedAttempts,
  lockedUntil,
} = {}) {
  return new Credential({
    userId: new UserId(userId),
    passwordHash,
    algorithm,
    updatedAt,
    failedAttempts,
    lockedUntil,
  });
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
  deviceLabel,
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
    ...(deviceLabel === undefined ? {} : { deviceLabel }),
  });
}

/**
 * Unidad de trabajo por usuario (S7, L33), en memoria.
 *
 * Existe por la misma razon que la de compania: `FOR UPDATE` sobre la fila de `user` es lo unico que
 * serializa dos logins simultaneos de la misma persona, y un caso de uso que escriba la sesion fuera del
 * bloqueo deja el `journal` sin el `lock:` y la prueba lo ve. La cola es FIFO y por usuario, no global:
 * dos usuarios distintos no se esperan.
 */
export function createUserUnitOfWork({ journal, resources = [] } = {}) {
  const calls = { run: 0, runLocked: 0 };
  const locks = [];
  const waiting = new Map();
  const held = new Set();
  const context = new AsyncLocalStorage();

  const owns = (key) => !context.getStore()?.has(key);

  const acquire = (key) => {
    if (!held.has(key)) {
      held.add(key);
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      const queue = waiting.get(key) ?? [];
      queue.push(resolve);
      waiting.set(key, queue);
    });
  };

  const release = (key) => {
    const queue = waiting.get(key) ?? [];
    const next = queue.shift();

    if (next === undefined) {
      held.delete(key);
      return;
    }

    next();
  };

  const companyLocks = [];

  const runWork = async (userId, work, ownsUser) => {
    const snapshots = resources.map((resource) => resource.snapshot());

    try {
      return await work();
    } catch (error) {
      for (let index = resources.length - 1; index >= 0; index -= 1) {
        resources[index].restore(snapshots[index]);
      }

      throw error;
    } finally {
      if (ownsUser) {
        journal?.push(`unlock:${userId.value}`);
        release(userId.value);
      }
    }
  };

  const runInContext = (key, work) => {
    const next = new Set(context.getStore() ?? []);
    next.add(key);
    return context.run(next, work);
  };

  return {
    calls,
    locks,
    companyLocks,
    async run(work) {
      calls.run += 1;
      const snapshots = resources.map((resource) => resource.snapshot());

      try {
        return await work();
      } catch (error) {
        for (let index = resources.length - 1; index >= 0; index -= 1) {
          resources[index].restore(snapshots[index]);
        }

        throw error;
      }
    },
    async runLocked(userId, work) {
      const ownsUser = owns(userId.value);

      if (ownsUser) {
        calls.runLocked += 1;
        locks.push(userId.value);
        await acquire(userId.value);
        journal?.push(`lock:${userId.value}`);
      }

      return runInContext(userId.value, () => runWork(userId, work, ownsUser));
    },
    async runLockedWithCompanies(userId, companyIds, work) {
      calls.runLocked += 1;
      locks.push(userId.value);
      const sorted = [
        ...new Map(companyIds.map((companyId) => [companyId.value, companyId])).values(),
      ].toSorted((left, right) => left.value.localeCompare(right.value));
      const keys = sorted.map((companyId) => `company:${companyId.value}`);
      const ownedKeys = [];

      for (const [index, key] of keys.entries()) {
        companyLocks.push(sorted[index].value);

        if (owns(key)) {
          await acquire(key);
          journal?.push(`lock:${sorted[index].value}`);
          ownedKeys.push(key);
        }
      }

      const ownsUser = owns(userId.value);

      if (ownsUser) {
        await acquire(userId.value);
        journal?.push(`lock:${userId.value}`);
      }

      const next = new Set(context.getStore() ?? []);
      for (const key of ownedKeys) {
        next.add(key);
      }
      next.add(userId.value);

      try {
        return await context.run(next, () => runWork(userId, work, ownsUser));
      } finally {
        for (const key of ownedKeys.toReversed()) {
          release(key);
        }
      }
    },
  };
}
