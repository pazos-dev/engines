import type { PermissionCatalog } from "../../domain/permission/index.js";
import type { StoredPermissionRow } from "./sync-plan.js";

/**
 * Que hacer con cada clave de la sincronizacion de D28, como decisiones con nombre.
 *
 * El plan es la respuesta a tres preguntas —¿esta? ¿dice lo mismo que el catalogo? ¿sobra?— y tenerlas
 * acá, en vez de repartidas en `if`/`continue` dentro del constructor del plan, es lo que permite
 * probar la clasificacion sin armar un plan entero.
 */
export class SyncRules {
  private constructor() {}

  /** La clave esta registrada y la tabla no la tiene: hay que insertarla. */
  static decidesInsert(row: StoredPermissionRow | undefined): boolean {
    return row === undefined;
  }

  /**
   * La fila esta y no coincide con el catalogo: `disableable`, la clave que reemplaza, o un `retired`
   * de una clave que volvio a registrarse. La regla no es "cambio `disableable`" sino "la fila no dice
   * lo que el catalogo dice", que es la unica formulacion que no se olvida de un campo.
   */
  static decidesUpdate(
    row: StoredPermissionRow | undefined,
    disableable: boolean,
    replaces: string | undefined,
  ): boolean {
    if (row === undefined) {
      return false;
    }

    return row.status !== "active" || row.disableable !== disableable || row.replaces !== replaces;
  }

  /** La tabla tiene una clave que el catalogo ya no registra y que todavia no fue retirada (D21). */
  static decidesRetire(catalog: PermissionCatalog, row: StoredPermissionRow): boolean {
    return !catalog.has(row.key) && row.status === "active";
  }
}
