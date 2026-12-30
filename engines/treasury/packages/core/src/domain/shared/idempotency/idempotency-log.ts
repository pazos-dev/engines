import { IdempotencyError } from "../errors/idempotency-error.js";
import { IdempotencyRules } from "./rules.js";

export interface IdempotencyEntry<T> {
  readonly key: string;
  readonly fingerprint: string;
  readonly result: T;
}

export interface ResolveIdempotencyInput<T> {
  readonly operation: string;
  readonly key: string;
  readonly fingerprint: string;
  readonly build: () => T;
}

export interface IdempotencyResolution<T> {
  readonly log: IdempotencyLog<T>;
  readonly result: T;
  readonly replayed: boolean;
}

/**
 * Registro puro de resultados idempotentes por clave.
 *
 * Reintentar con la misma clave y huella devuelve el resultado original sin reconstruirlo; una
 * huella distinta para la misma clave es conflicto y no ejecuta el constructor.
 */
export class IdempotencyLog<T> {
  readonly entries: readonly IdempotencyEntry<T>[];

  private constructor(entries: readonly IdempotencyEntry<T>[]) {
    this.entries = Object.freeze([...entries]);
    Object.freeze(this);
  }

  static empty<T>(): IdempotencyLog<T> {
    return new IdempotencyLog<T>([]);
  }

  find(key: string): IdempotencyEntry<T> | null {
    if (!IdempotencyRules.isKey(key)) {
      throw IdempotencyError.invalidKey();
    }
    return this.entries.find((entry) => entry.key === key) ?? null;
  }

  resolve(input: ResolveIdempotencyInput<T>): IdempotencyResolution<T> {
    if (!IdempotencyRules.isKey(input.key)) {
      throw IdempotencyError.invalidKey();
    }
    if (!IdempotencyRules.isFingerprint(input.fingerprint)) {
      throw IdempotencyError.invalidFingerprint();
    }

    const existing = this.entries.find((entry) => entry.key === input.key) ?? null;
    if (existing !== null) {
      if (existing.fingerprint !== input.fingerprint) {
        throw IdempotencyError.keyConflict(input.operation);
      }
      return { log: this, result: existing.result, replayed: true };
    }

    const result = input.build();
    const entry: IdempotencyEntry<T> = Object.freeze({
      key: input.key,
      fingerprint: input.fingerprint,
      result,
    });
    return {
      log: new IdempotencyLog<T>([...this.entries, entry]),
      result,
      replayed: false,
    };
  }
}
