import type { Membership } from "../../domain/membership/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";

/**
 * Las reglas de D27, en un solo lugar.
 *
 * Vive aparte del contexto porque es la decision, no el almacenamiento: la misma pregunta se hace al
 * construir el contexto, al revisar una fila sincronizada y —desde la segunda mitad de T11— al
 * comparar los permisos de un actor con los del rol que quiere asignar. Repetirla en un `if` por
 * sitio es como se termina con dos definiciones de "concede" que no coinciden.
 */
export class PermissionRules {
  private constructor() {}

  /**
   * Una clave concede si el catalogo la registra **y** la compania no la desactivo.
   *
   * Una clave que el catalogo no registra no se concede aunque un rol la nombre: es la fila que quedo
   * de un permiso retirado (D28), y dejarla pasar seria un privilegio fantasma.
   */
  /**
   * D27/L15: una membresia que no esta activa, o que no tiene ningun rol, no resuelve permisos.
   *
   * Un miembro suspendido no actua, y sin roles no hay nada que unir: las dos razones terminan en el
   * mismo contexto vacio, y por eso la decision tiene un solo nombre.
   */
  static resolvesNoPermissions(membership: Membership): boolean {
    return !membership.isActive || membership.roleIds.length === 0;
  }

  static grants(
    catalog: PermissionCatalog,
    disabledKeys: ReadonlySet<string>,
    permissionKey: string,
  ): boolean {
    return catalog.has(permissionKey) && !disabledKeys.has(permissionKey);
  }
}
