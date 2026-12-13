import type { PermissionCatalog } from "../../domain/permission/index.js";
import type { PermissionKey } from "../../domain/shared/index.js";

/**
 * Las dos preguntas de D21/S17 antes de tocar el catalogo de una compania, con nombre.
 *
 * Son dos decisiones distintas y por eso no son una sola: una clave que el host no registro no se
 * puede desactivar porque no hay nada que desactivar —y el error es el del catalogo—, y una clave
 * registrada que el host marco `disableable: false` no se puede desactivar porque la compania se
 * quedaria sin forma de revertir sus propias decisiones.
 *
 * `PermissionCatalog.canDisable` responde `false` para las dos, que es lo correcto como predicado y es
 * exactamente lo que impide usarlo como unica guarda: los dos desenlaces necesitan errores distintos y
 * una guarda sola los confundiria.
 */
export class PermissionToggleRules {
  private constructor() {}

  /** D21/S17: la clave esta en el catalogo que el host registro. */
  static isRegistered(catalog: PermissionCatalog, permissionKey: string | PermissionKey): boolean {
    return catalog.has(permissionKey);
  }

  /** D21: el host no protegio esta clave, asi que esta compania puede ocultarla. */
  static isDisableable(catalog: PermissionCatalog, permissionKey: string | PermissionKey): boolean {
    return catalog.canDisable(permissionKey);
  }
}
