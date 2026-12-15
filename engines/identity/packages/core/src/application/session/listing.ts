import { SessionListingError } from "./errors.js";

/**
 * El tope que una lectura paginada de sesiones puede pedir en una sola pagina.
 *
 * Las sesiones vivas por usuario son pocas con la politica normal, pero el listado es publico y no
 * tiene por que aceptar un `limit` sin tope: 100 filas alcanza para mostrar y para los recorridos
 * internos paginados sin traer la tabla entera de una persona en una sentencia.
 */
export const DEFAULT_SESSION_PAGE_LIMIT = 20;
export const MAX_SESSION_PAGE_LIMIT = 100;

/** Lo que un llamador pide para una pagina; los ausentes caen al valor por defecto. */
export interface SessionPageRequest {
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

/** La pagina ya validada que recibe el repositorio. */
export interface SessionPage {
  readonly limit: number;
  readonly offset: number;
}

/**
 * Normaliza y valida una pagina de sesiones.
 *
 * `offset` no tiene tope artificial: pedir mas alla del final devuelve una lista vacia, que es la
 * respuesta honesta de una pagina. `limit` si esta acotado por `MAX_SESSION_PAGE_LIMIT`.
 */
export function resolveSessionPage(request: SessionPageRequest = {}): SessionPage {
  const limit = request.limit ?? DEFAULT_SESSION_PAGE_LIMIT;
  const offset = request.offset ?? 0;

  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SESSION_PAGE_LIMIT) {
    throw SessionListingError.invalidLimit(MAX_SESSION_PAGE_LIMIT);
  }

  if (!Number.isInteger(offset) || offset < 0) {
    throw SessionListingError.invalidOffset();
  }

  return { limit, offset };
}
