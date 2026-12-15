import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { SCRYPT_PARAMETERS } from "@pazos-dev/identity-core";
import type { CredentialAlgorithm, PasswordHasher } from "@pazos-dev/identity-core";

import { BoundedConcurrency } from "./concurrency.js";
import { PasswordHasherError } from "./errors.js";
import { DEFAULT_MAX_CONCURRENCY, MAX_PASSWORD_LENGTH } from "./limits.js";

const SALT_BYTES = 16;
const MIN_KEY_LENGTH = 16;
const MAX_KEY_LENGTH = 128;
const MIN_SALT_BYTES = 8;
const MAX_SALT_BYTES = 64;
const MAX_R = 32;
const MAX_P = 16;
const MAX_VERIFY_MEMORY_BYTES = 256 * 1024 * 1024;
const MIN_SECRET_HASH_LENGTH = 32;
const MAX_SECRET_HASH_LENGTH = 512;
const PARAMETER_PATTERN = /^[1-9]\d*$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const WHITESPACE = /\s/;

export interface ScryptPasswordHasherOptions {
  readonly N?: number;
  readonly r?: number;
  readonly p?: number;
  readonly keyLength?: number;
  readonly maxConcurrency?: number;
}

interface ScryptParams {
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly keyLength: number;
}

interface ParsedScryptHash extends ScryptParams {
  readonly salt: Buffer;
  readonly digest: Buffer;
}

/**
 * Implementacion de referencia de `PasswordHasher` con scrypt de `node:crypto`.
 *
 * - Formato: `scrypt$N$r$p$salt$hash`, con salt y digest en base64url; el string lleva adentro su
 *   algoritmo y parametros, y entra en la forma de hash secreto del core (32..512 caracteres).
 * - `hash` y `verify` corren scrypt de forma asincronica en el threadpool de libuv, con un limite
 *   de derivaciones concurrentes y cola FIFO para el resto.
 * - `verify` usa los parametros guardados en el string y compara con `timingSafeEqual`; un hash
 *   malformado, de otro algoritmo o con parametros imposibles responde `false`, nunca lanza.
 * - `decoyHash` no se cachea: codifica los parametros de hoy con salt y digest aleatorios, asi que
 *   verificar contra el paga exactamente el mismo scrypt que una credencial real sin derivar dos
 *   veces en el camino de cuenta inexistente.
 * - `needsRehash` responde `true` para hashes malformados, de otro algoritmo o con algun parametro
 *   mas debil que los actuales; un hash con parametros iguales o mas fuertes queda `false`.
 * - La contrasena se valida con la regla de `PlainPassword` (texto no vacio) y el tope de
 *   `MAX_PASSWORD_LENGTH`; pasarse lanza `PasswordHasherError` con codigo `PASSWORD_TOO_LONG`.
 */
export class ScryptPasswordHasher implements PasswordHasher {
  readonly algorithm: CredentialAlgorithm = "scrypt";
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly keyLength: number;
  readonly maxConcurrency: number;
  readonly #limiter: BoundedConcurrency;

  constructor(options: ScryptPasswordHasherOptions = {}) {
    this.N = requirePowerOfTwo(options.N ?? SCRYPT_PARAMETERS.N, "N");
    this.r = requirePositiveInteger(options.r ?? SCRYPT_PARAMETERS.r, "r");
    this.p = requirePositiveInteger(options.p ?? SCRYPT_PARAMETERS.p, "p");
    this.keyLength = requireBoundedInteger(
      options.keyLength ?? SCRYPT_PARAMETERS.keyLength,
      "keyLength",
      MIN_KEY_LENGTH,
      MAX_KEY_LENGTH,
    );
    this.maxConcurrency = requirePositiveInteger(
      options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY,
      "maxConcurrency",
    );
    this.#limiter = new BoundedConcurrency(this.maxConcurrency);
  }

  async hash(plainPassword: string): Promise<string> {
    const password = requirePlainPassword(plainPassword);
    const salt = randomBytes(SALT_BYTES);
    const params = this.#params();
    const digest = await this.#limiter.run(() => deriveKey(password, salt, params));
    return encodeHash(params, salt, digest);
  }

  decoyHash(): Promise<string> {
    const params = this.#params();
    const salt = randomBytes(SALT_BYTES);
    const digest = randomBytes(params.keyLength);
    return Promise.resolve(encodeHash(params, salt, digest));
  }

  async verify(plainPassword: string, storedHash: string): Promise<boolean> {
    const password = requirePlainPassword(plainPassword);
    const parsed = parseStoredHash(storedHash);
    if (parsed === null) {
      return false;
    }

    let derived: Buffer;
    try {
      derived = await this.#limiter.run(() => deriveKey(password, parsed.salt, parsed));
    } catch {
      return false;
    }

    if (derived.length !== parsed.digest.length) {
      return false;
    }
    return timingSafeEqual(derived, parsed.digest);
  }

  needsRehash(storedHash: string): boolean {
    const parsed = parseStoredHash(storedHash);
    if (parsed === null) {
      return true;
    }
    return (
      parsed.N < this.N ||
      parsed.r < this.r ||
      parsed.p < this.p ||
      parsed.digest.length < this.keyLength
    );
  }

  #params(): ScryptParams {
    return { N: this.N, r: this.r, p: this.p, keyLength: this.keyLength };
  }
}

function requirePlainPassword(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw PasswordHasherError.invalidPassword();
  }
  if (value.length > MAX_PASSWORD_LENGTH) {
    throw PasswordHasherError.passwordTooLong(value.length, MAX_PASSWORD_LENGTH);
  }
  return value;
}

function requirePositiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw PasswordHasherError.invalidOptions(`${name} must be a positive integer`);
  }
  return value;
}

function requireBoundedInteger(value: number, name: string, min: number, max: number): number {
  requirePositiveInteger(value, name);
  if (value < min || value > max) {
    throw PasswordHasherError.invalidOptions(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

function requirePowerOfTwo(value: number, name: string): number {
  requirePositiveInteger(value, name);
  if (value < 2 || !Number.isInteger(Math.log2(value))) {
    throw PasswordHasherError.invalidOptions(`${name} must be a power of two greater than 1`);
  }
  return value;
}

function maxmemFor(N: number, r: number, p: number): number {
  // OpenSSL necesita el costo base mas un margen por bloque y por paralelismo; el default de Node
  // (32 MB) no alcanza para N=2^15, r=8.
  return 128 * N * r + 128 * r * p + 1024 * 1024;
}

function deriveKey(password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> {
  const { N, r, p, keyLength } = params;
  const maxmem = maxmemFor(N, r, p);
  return new Promise((resolve, reject) => {
    try {
      scrypt(password, salt, keyLength, { N, r, p, maxmem }, (error, derivedKey) => {
        if (error) {
          reject(error);
        } else {
          resolve(derivedKey);
        }
      });
    } catch (error) {
      reject(error);
    }
  });
}

function encodeHash(params: ScryptParams, salt: Buffer, digest: Buffer): string {
  const saltText = salt.toString("base64url");
  const digestText = digest.toString("base64url");
  return `scrypt$${params.N}$${params.r}$${params.p}$${saltText}$${digestText}`;
}

function parseStoredHash(storedHash: string): ParsedScryptHash | null {
  if (typeof storedHash !== "string") {
    return null;
  }
  if (
    storedHash.length < MIN_SECRET_HASH_LENGTH ||
    storedHash.length > MAX_SECRET_HASH_LENGTH ||
    WHITESPACE.test(storedHash)
  ) {
    return null;
  }

  const parts = storedHash.split("$");
  if (parts.length !== 6) {
    return null;
  }
  const [algorithm, nText, rText, pText, saltText, digestText] = parts;
  if (
    algorithm !== "scrypt" ||
    nText === undefined ||
    rText === undefined ||
    pText === undefined ||
    saltText === undefined ||
    digestText === undefined
  ) {
    return null;
  }

  const N = parseParameter(nText);
  const r = parseParameter(rText);
  const p = parseParameter(pText);
  if (N === null || r === null || p === null) {
    return null;
  }
  if (N < 2 || !Number.isInteger(Math.log2(N)) || r > MAX_R || p > MAX_P) {
    return null;
  }
  if (128 * N * r > MAX_VERIFY_MEMORY_BYTES) {
    return null;
  }

  const salt = decodeBase64Url(saltText);
  const digest = decodeBase64Url(digestText);
  if (salt === null || digest === null) {
    return null;
  }
  if (
    salt.length < MIN_SALT_BYTES ||
    salt.length > MAX_SALT_BYTES ||
    digest.length < MIN_KEY_LENGTH ||
    digest.length > MAX_KEY_LENGTH
  ) {
    return null;
  }

  return { N, r, p, keyLength: digest.length, salt, digest };
}

function parseParameter(text: string): number | null {
  if (!PARAMETER_PATTERN.test(text)) {
    return null;
  }
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

function decodeBase64Url(text: string): Buffer | null {
  if (!BASE64URL_PATTERN.test(text)) {
    return null;
  }
  const decoded = Buffer.from(text, "base64url");
  return decoded.toString("base64url") === text ? decoded : null;
}
