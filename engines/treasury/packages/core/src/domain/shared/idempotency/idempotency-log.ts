import { IdempotencyError } from "../errors/idempotency-error.js";
import { IdempotencyRules } from "./rules.js";

export interface IdempotencyEntry<T> {
  readonly operation: string;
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
 * Registro puro de resultados idempotentes por operacion y clave.
 *
 * La misma clave en otra operacion resuelve de forma independiente; dentro de la misma operacion,
 * reintentar con la misma huella devuelve el resultado original y una huella distinta es
 * conflicto sin ejecutar el constructor.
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

  find(operation: string, key: string): IdempotencyEntry<T> | null {
    if (!IdempotencyRules.isKey(operation) || !IdempotencyRules.isKey(key)) {
      throw IdempotencyError.invalidKey();
    }
    return this.entries.find((entry) => entry.operation === operation && entry.key === key) ?? null;
  }

  resolve(input: ResolveIdempotencyInput<T>): IdempotencyResolution<T> {
    if (!IdempotencyRules.isKey(input.key)) {
      throw IdempotencyError.invalidKey();
    }
    if (!IdempotencyRules.isFingerprint(input.fingerprint)) {
      throw IdempotencyError.invalidFingerprint();
    }

    if (!IdempotencyRules.isKey(input.operation)) {
      throw IdempotencyError.invalidKey("an idempotency operation must be a non-empty string");
    }
    const existing =
      this.entries.find(
        (entry) => entry.operation === input.operation && entry.key === input.key,
      ) ?? null;
    if (existing !== null) {
      if (existing.fingerprint !== input.fingerprint) {
        throw IdempotencyError.keyConflict(input.operation, input.key);
      }
      return { log: this, result: existing.result, replayed: true };
    }

    const result = input.build();
    const entry: IdempotencyEntry<T> = Object.freeze({
      operation: input.operation,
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
