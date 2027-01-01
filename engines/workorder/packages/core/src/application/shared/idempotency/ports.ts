/** Identidad de una clave idempotente dentro de la empresa del ambito activo. */
export interface IdempotencyKeyParts {
  readonly scope: string;
  readonly operation: string;
  readonly key: string;
}

export interface IdempotencyClaimRequest extends IdempotencyKeyParts {
  readonly fingerprint: string;
}

export type IdempotencyClaimResult =
  | { readonly status: "acquired"; readonly operationId: string; readonly claimId: string }
  | { readonly status: "replayed"; readonly resultRef: string | null; readonly result: unknown };

export interface IdempotencyCompleteRequest extends IdempotencyKeyParts {
  readonly claimId: string;
  readonly resultRef?: string | undefined;
  readonly result?: unknown;
}

/**
 * Registro de claves idempotentes en la transaccion del efecto.
 *
 * `claim` inserta la clave o resuelve la existente por fingerprint: replay devuelve el resultado
 * guardado; un fingerprint distinto falla con conflicto y una clave en curso con in-progress.
 * `complete` es condicional al `claimId` y a `in_progress`; si la reclamacion se perdio devuelve
 * false sin sobrescribir nada. Un rollback descarta la clave junto con el efecto.
 */
export interface IdempotencyStore {
  claim(request: IdempotencyClaimRequest): Promise<IdempotencyClaimResult>;
  complete(request: IdempotencyCompleteRequest): Promise<boolean>;
}
