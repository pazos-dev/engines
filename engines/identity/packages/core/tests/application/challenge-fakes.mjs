import { IdentityChallenge, UserId } from "../../dist/index.js";

/**
 * Dobles funcionales del puerto de desafios (D9), aparte de `fakes.mjs` porque ese archivo ya esta
 * en el tope de lineas que mira el linter: son los mismos dobles, no otra tecnica.
 */

/**
 * Un desafio guardado con su dueno. El token crudo no entra al dominio: se pasa el hash ya hecho,
 * que es lo que produce `TokenGenerator` en el caso de uso.
 */
export function buildChallenge({
  userId = "user-1",
  tokenHash,
  purpose = "verify_email",
  expiresAt = new Date("2024-05-02T00:00:00.000Z"),
  consumedAt,
} = {}) {
  return {
    userId: new UserId(userId),
    challenge: new IdentityChallenge({ tokenHash, purpose, expiresAt, consumedAt }),
  };
}

/**
 * Desafios en memoria, con la clave puesta donde la pone el adaptador: hash + proposito (D31).
 *
 * El registro que guarda cada entrada es `{ userId, challenge }`, que es lo que devuelve el puerto:
 * el agregado no lleva dueno y el caso de uso necesita las dos cosas.
 */
export function createIdentityChallengeRepository(initial = []) {
  const keyOf = (record) => `${record.challenge.purpose}:${record.challenge.tokenHash}`;
  const idOf = (userId) => (typeof userId === "string" ? userId : userId.value);
  const items = new Map(initial.map((record) => [keyOf(record), record]));
  const calls = { findByTokenHash: 0, consumeOnce: 0, insert: 0, deleteByUserAndPurpose: 0 };
  const asked = [];

  return {
    calls,
    asked,
    size: () => items.size,
    snapshot: () => new Map(items),
    restore: (saved) => {
      items.clear();

      for (const [key, value] of saved) {
        items.set(key, value);
      }
    },
    forToken: (tokenHash, purpose) => items.get(`${purpose}:${tokenHash}`) ?? null,
    /** Los desafios guardados del usuario para ese proposito, sin filtrar por estado. */
    forUser: (userId, purpose) =>
      [...items.values()].filter(
        (record) => record.userId.value === idOf(userId) && record.challenge.purpose === purpose,
      ),
    async findByTokenHash(tokenHash, purpose) {
      calls.findByTokenHash += 1;
      asked.push(`${purpose}:${tokenHash}`);

      return items.get(`${purpose}:${tokenHash}`) ?? null;
    },
    async consumeOnce(tokenHash, purpose, now) {
      calls.consumeOnce += 1;
      const record = items.get(`${purpose}:${tokenHash}`) ?? null;

      if (record === null || !record.challenge.isConsumableAt(now)) {
        return null;
      }

      const consumed = record.challenge.consume(now, purpose);
      const claimed = { userId: record.userId, challenge: consumed };
      items.set(keyOf(claimed), claimed);
      return claimed;
    },
    async insert(record) {
      calls.insert += 1;
      items.set(keyOf(record), record);
    },
    async deleteByUserAndPurpose(userId, purpose) {
      calls.deleteByUserAndPurpose += 1;

      for (const entry of [...items.values()]) {
        if (entry.userId.value === idOf(userId) && entry.challenge.purpose === purpose) {
          items.delete(keyOf(entry));
        }
      }
    },
  };
}
