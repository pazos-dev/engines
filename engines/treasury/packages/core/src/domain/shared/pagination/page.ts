/** Limite por omision de una pagina; el maximo duro es `PAGE_MAX_LIMIT`. */
export const PAGE_DEFAULT_LIMIT = 50;
export const PAGE_MAX_LIMIT = 100;

/** Solicitud de pagina keyset: cursor opaco y limite explicito u omitido. */
export interface PageRequest {
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

/** Una pagina keyset: elementos y cursor opaco de continuacion. */
export interface KeysetPage<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}
