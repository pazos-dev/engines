/**
 * El almacen durable de claves de idempotencia (S7, D43, A7).
 *
 * El puerto es de la capa de aplicacion y el caso de uso lo llama **dentro de su unidad de trabajo**:
 * la fila reclamada viaja en la misma transaccion que la operacion de negocio, asi que si la
 * operacion falla el reclamo se revierte y la clave sigue sirviendo para reintentar. El adaptador
 * resuelve el reclamo con un unico de alcance (operacion, compania, actor, key_hash); actor y
 * compania ausentes se guardan con un valor centinela para que el `unique` los trate como iguales.
 *
 * `claim` reserva la fila o contesta que ya existe: mismo `requestHash` devuelve el resultado seguro
 * guardado y otro `requestHash` devuelve `conflict`. Una fila vencida en `now` se puede volver a
 * reclamar. El resultado solo contiene ids y referencias, nunca tokens ni secretos.
 */
export interface IdempotencyScope {
  readonly operation: string;
  readonly actorId?: string | undefined;
  readonly companyId?: string | undefined;
}

export type IdempotencyResultValue = string | readonly string[];

export type IdempotencySafeResult = Readonly<Record<string, IdempotencyResultValue>>;

export interface IdempotencyClaim {
  readonly scope: IdempotencyScope;
  readonly keyHash: string;
  readonly requestHash: string;
  readonly now: Date;
  readonly expiresAt: Date;
}

export type IdempotencyClaimResult =
  | { readonly status: "acquired" }
  | { readonly status: "replayed"; readonly result: IdempotencySafeResult }
  | { readonly status: "conflict" };

export interface IdempotencyResultUpdate {
  readonly scope: IdempotencyScope;
  readonly keyHash: string;
  readonly result: IdempotencySafeResult;
}

export interface IdempotencyStore {
  claim(request: IdempotencyClaim): Promise<IdempotencyClaimResult>;

  storeResult(update: IdempotencyResultUpdate): Promise<void>;
}

/** Lo minimo de una transaccion que necesita un caso de uso sin unidad de trabajo propia. */
export interface IdempotencyTransaction {
  run<T>(work: () => Promise<T>): Promise<T>;
}
