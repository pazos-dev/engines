import { sha256Hex } from "./digest.js";
import { IdempotencyError } from "./errors.js";
import { idempotencyFingerprint } from "./fingerprint.js";
import type { IdempotencySafeResult, IdempotencyScope, IdempotencyStore } from "./ports.js";

export interface IdempotentRequest {
  readonly key?: string | undefined;
  readonly operation: string;
  readonly actorId?: string | undefined;
  readonly companyId?: string | undefined;
  readonly request: Readonly<Record<string, unknown>>;
  readonly now: Date;
  readonly expiresAt: Date;
  readonly store?: IdempotencyStore | undefined;
}

export interface IdempotentOutcome<T> {
  readonly safe: IdempotencySafeResult;
  readonly result: T;
}

/**
 * El ciclo idempotente completo: reclamar, ejecutar y guardar el resultado seguro.
 *
 * Sin clave no toca el almacen y corre el trabajo tal cual: la idempotencia es opt-in del host
 * (D43). Con clave, el reclamo y el resultado se escriben sobre la transaccion que ya abrio el caso
 * de uso; un fallo del trabajo revierte fila y operacion juntas. Un replay no ejecuta el trabajo ni
 * emite secretos nuevos: el resultado guardado solo tiene referencias y el caso de uso decide que
 * parte de la respuesta puede reconstruir sin volver a exponer un token.
 */
export async function runIdempotent<T>(
  request: IdempotentRequest,
  work: () => Promise<IdempotentOutcome<T>>,
  replay: (stored: IdempotencySafeResult) => Promise<T>,
): Promise<T> {
  if (request.key === undefined) {
    return (await work()).result;
  }

  const key = requireKey(request.key);
  const store = request.store;

  if (store === undefined) {
    throw IdempotencyError.storeNotConfigured(request.operation);
  }

  const keyHash = sha256Hex(key);
  const requestHash = sha256Hex(idempotencyFingerprint(request.request));
  const scope: IdempotencyScope = {
    operation: request.operation,
    ...(request.actorId === undefined ? {} : { actorId: request.actorId }),
    ...(request.companyId === undefined ? {} : { companyId: request.companyId }),
  };
  const claimed = await store.claim({
    scope,
    keyHash,
    requestHash,
    now: request.now,
    expiresAt: request.expiresAt,
  });

  if (claimed.status === "conflict") {
    throw IdempotencyError.keyConflict(request.operation);
  }

  if (claimed.status === "replayed") {
    return replay(claimed.result);
  }

  const executed = await work();

  await store.storeResult({ scope, keyHash, result: executed.safe });

  return executed.result;
}

function requireKey(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > 200) {
    throw IdempotencyError.invalidKey();
  }

  return value;
}
