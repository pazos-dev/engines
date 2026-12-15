import { createHash, randomUUID } from "node:crypto";

import { PASSWORD } from "./catalog.mjs";

// Implementaciones baratas de los puertos criptograficos para los modos `core` y `postgres`: el
// costo de scrypt y del CSPRNG se mide aparte (`scripts/crypto.mjs`) y en `full` se usa la
// implementacion real de @pazos-dev/identity-node. Aca se aísla el costo del motor y de PostgreSQL.

/** Digest determinista de 64 hex: barato y con la forma que exige el dominio. */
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

export function encodePassword(plainPassword) {
  return `scrypt$32768$8$1$${digest(`salt:${plainPassword}`)}$${digest(`digest:${plainPassword}`)}`;
}

export function createFastHasher() {
  const hash = encodePassword(PASSWORD);
  const decoy = encodePassword("decoy-password-nobody-knows");

  return {
    algorithm: "scrypt",
    async hash(_plainPassword) {
      return hash;
    },
    async decoyHash() {
      return decoy;
    },
    async verify(plainPassword, storedHash) {
      return storedHash === encodePassword(plainPassword);
    },
    needsRehash() {
      return false;
    },
  };
}

export function createFastTokens(prefix = "bench") {
  let issued = 0;

  const hash = async (token) =>
    `sha256:${createHash("sha256").update(token, "utf8").digest("hex")}`;

  return {
    hash,
    async issue() {
      issued += 1;
      const token = `${prefix}-token-${issued}-${randomUUID()}`;
      return { token, tokenHash: await hash(token) };
    },
  };
}

export function createIds() {
  return { newId: () => randomUUID() };
}

export function createClock() {
  return { now: () => new Date() };
}
