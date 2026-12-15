import type { ArticleSearchCounts } from "./articleQueries.js";

/**
 * Puerto de caché de los conteos de una búsqueda (S8).
 *
 * Guarda los dos números de una página —`total` y `catalogTotal`— bajo una clave que
 * depende sólo de los tokens. **No hay invalidación por escritura**: un alta no
 * refresca el número y el llamador elige el TTL sabiendo eso (S8, L3). El motor no
 * ofrece `delete` justamente para no prometer una coherencia que no da.
 *
 * `read` devuelve `null` cuando no hay entrada o ya expiró: el motor no distingue una
 * cosa de la otra, porque en los dos casos tiene que contar.
 */
export default interface ArticleSearchCountCache {
  read(key: string): ArticleSearchCounts | null | Promise<ArticleSearchCounts | null>;
  write(key: string, value: ArticleSearchCounts, ttlSeconds: number): void | Promise<void>;
}

/** Lo que recibe `ArticleQueries` para cachear conteos: el puerto y su TTL (S8). */
export interface ArticleSearchCountCacheOptions {
  readonly cache: ArticleSearchCountCache;
  /** Segundos que vive cada entrada: lo elige el llamador (S8, L3). */
  readonly ttlSeconds: number;
}

/**
 * El separador entre el filtro de categoría y los tokens de la clave.
 *
 * No aparece en un id ni en un token plegado, así que dos búsquedas distintas no
 * pueden armar la misma clave por concatenación.
 */
const KEY_SEPARATOR = "\u0000";

/**
 * La clave de una búsqueda: sus tokens ordenados alfabéticamente (S8).
 *
 * El score no depende del orden en que llegaron los tokens, así que "dis a15" y
 * "a15 dis" son la misma entrada. Tampoco dependen de la clave el cursor ni la
 * ventana: la misma entrada sirve para todas las páginas del mismo texto.
 *
 * El filtro de categoría sí entra en la clave (S12): dos subárboles con el mismo texto
 * tienen totales distintos y una entrada no puede responder por la otra. Se guarda el
 * id pedido, no la lista de descendientes, y la clave sin categoría queda igual que
 * siempre.
 */
export const countCacheKeyOf = (tokens: readonly string[], categoryId?: string): string => {
  const text = tokens.toSorted().join(" ");

  return categoryId === undefined ? text : `category:${categoryId}${KEY_SEPARATOR}${text}`;
};
