import { canonicalJson, sha256Hex } from "../idempotency/index.js";
import { PaginationError } from "./errors.js";

export const PAGE_DEFAULT_LIMIT = 50;
export const PAGE_MAX_LIMIT = 100;

/** Solicitud de pagina keyset: cursor opaco, limite explicito y total opt-in. */
export interface PageRequest {
  readonly cursor?: string;
  readonly limit?: number;
  readonly total?: boolean;
}

/** Una pagina keyset: cursor de continuacion solo si hay mas filas y total opcional. */
export interface CursorPage<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string;
  readonly total?: number;
}

/** Ventana validada de un listado ordenado por una clave numerica unica e inmutable. */
export function pageWindow(page: PageRequest, binding: unknown) {
  const limit = page.limit ?? PAGE_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_MAX_LIMIT) {
    throw PaginationError.invalidLimit(PAGE_MAX_LIMIT);
  }
  // El checksum ata el cursor a la empresa y al filtro que lo emitieron.
  const encode = (key: number): string => `v1.${key}.${sha256Hex(canonicalJson({ binding, key }))}`;
  let after: number | undefined;
  if (page.cursor !== undefined) {
    after = Number(String(page.cursor).split(".")[1]);
    if (!Number.isSafeInteger(after) || encode(after) !== page.cursor) {
      throw PaginationError.invalidCursor();
    }
  }
  return { limit, after, includeTotal: page.total === true, encode };
}
