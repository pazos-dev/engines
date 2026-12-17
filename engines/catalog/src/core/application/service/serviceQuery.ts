import type Service from "../../domain/service/service.js";
import type { ServiceCursor } from "./serviceCursor.js";

export interface ServiceFilter {
  /** Texto plegado a buscar como substring en el nombre plegado; ausente es todos. */
  readonly text?: string;
  /**
   * Ausente es sin filtro; presente filtra por categoría y suma los globales solo con
   * `includeGlobal: true`. Lista vacía sin `includeGlobal` no coincide con ninguno.
   */
  readonly categoryIds?: readonly string[];
  readonly includeGlobal?: boolean;
  /** Posición keyset `(nameFolded, id)` de la última fila entregada. */
  readonly cursor?: ServiceCursor;
  readonly limit: number;
}

export interface ServicePage {
  readonly items: readonly Service[];
  readonly total: number;
  readonly nextCursor: string | null;
}
