import type Service from "./service.js";
import type { ServiceCursor } from "./serviceCursor.js";

/**
 * Filtro de lectura que el adaptador resuelve: qué buscar, qué ventana y desde dónde.
 *
 * `limit` llega ya resuelto y validado por la aplicación: el adaptador no decide
 * la página, solo la corta.
 */
export interface ServiceFilter {
  /**
   * Texto a buscar en el nombre plegado; ausente significa todos. Entra el
   * servicio cuyo nombre plegado —con `foldText`— contiene el texto plegado como
   * substring.
   */
  readonly text?: string;
  /**
   * Categorías por las que se filtra: ausente es sin filtro de categoría; cuando
   * viene, entra el servicio cuyo `categoryId` está en la lista, y además los
   * servicios globales (`categoryId: null`) entran solo si `includeGlobal` es
   * `true`. Una lista vacía con `includeGlobal` falso o ausente no coincide con
   * ninguno; con `includeGlobal: true` coincide solo con los globales.
   */
  readonly categoryIds?: readonly string[];
  /**
   * Incluye los servicios globales cuando hay `categoryIds`. Sin `categoryIds` no
   * filtra nada: entran todos los que pasen `text`.
   */
  readonly includeGlobal?: boolean;
  /**
   * Posición keyset `(nameFolded, id)`: la ventana empieza estrictamente después
   * de esa posición en el orden de la página, sin repetir ni saltear filas, incluso
   * con nombres plegados iguales. No hay offset.
   */
  readonly cursor?: ServiceCursor;
  readonly limit: number;
}

/**
 * Ventana de servicios más el total del mismo filtro, no el de la ventana.
 *
 * El orden es `(nameFolded ascendente, id ascendente)`, con comparación de código,
 * donde `nameFolded` es el nombre plegado con la regla del motor. `total` es la
 * cantidad de servicios que cumplen `text` y el filtro de categoría/global sin
 * acotar por cursor ni por `limit`; una ventana más allá del total devuelve
 * `items` vacío con `total` intacto y no es un error. `nextCursor` es `null` si no
 * hay más coincidencias después de la ventana entregada; si hay, lleva la posición
 * `{ nameFolded, id }` de la última fila entregada.
 */
export interface ServicePage {
  readonly items: readonly Service[];
  readonly total: number;
  readonly nextCursor: string | null;
}
