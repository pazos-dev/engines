/** Limite por omision de una pagina; el maximo duro es `PAGE_MAX_LIMIT`. */
export const PAGE_DEFAULT_LIMIT = 50;
export const PAGE_MAX_LIMIT = 100;

/** Solicitud de pagina keyset: cursor opaco, limite explicito y total opt-in. */
export interface PageRequest {
  readonly cursor?: string;
  readonly limit?: number;
  readonly total?: boolean;
}

/** Una pagina keyset: elementos, cursor de continuacion solo si hay mas filas y total opcional. */
export interface CursorPage<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string;
  readonly total?: number;
}
