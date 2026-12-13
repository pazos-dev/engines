import type { RoleId } from "../../domain/shared/index.js";

/**
 * La guarda anti-escalada (D23), como decision con nombre.
 *
 * El criterio es siempre el mismo y **nunca mira el nombre del rol**: se comparan conjuntos de claves
 * de permiso. Un rol queda dentro de un actor cuando cada una de sus claves esta en el conjunto
 * efectivo del actor. El nombre no dice nada: un rol llamado `owner` con una sola clave es asignable
 * por quien tiene esa clave, y un rol llamado `reader` con todas no lo es.
 *
 * Las claves del actor llegan ya resueltas por `GetEffectivePermissions` (D27, L11) —union de sus
 * roles, interseccion con el catalogo y menos lo desactivado por la compania—. Las del rol llegan
 * crudas porque son la definicion de lo que el rol concede: una clave desactivada o retirada que el rol
 * todavia nombra cuenta como exceso, y eso es deliberado, porque el guard prefiere negar antes que
 * dejar pasar un conjunto que no pudo verificar como concedido.
 */
export class RoleGrantRules {
  private constructor() {}

  /** D23: todas las claves del rol estan en el conjunto efectivo del actor. */
  static isWithinActorPermissions(
    rolePermissionKeys: readonly string[],
    actorPermissionKeys: readonly string[],
  ): boolean {
    const granted = new Set(actorPermissionKeys);

    return rolePermissionKeys.every((permissionKey) => granted.has(permissionKey));
  }

  /**
   * D23: escribir las claves de un rol exige que el actor alcance al rol de **hoy** y al de
   * **despues**.
   *
   * Mirar solo el resultado dejaria que un admin vaciara un rol que no alcanza —quitarle permisos a
   * otro es disponer de privilegios ajenos—; mirar solo el estado actual impediria corregir un rol que
   * ya esta de mas.
   */
  static canRewriteRole(
    currentPermissionKeys: readonly string[],
    nextPermissionKeys: readonly string[],
    actorPermissionKeys: readonly string[],
  ): boolean {
    return (
      RoleGrantRules.isWithinActorPermissions(currentPermissionKeys, actorPermissionKeys) &&
      RoleGrantRules.isWithinActorPermissions(nextPermissionKeys, actorPermissionKeys)
    );
  }

  /**
   * D22: el rol `owner` se reconoce por id, nunca por nombre, y sacarlo es una operacion de ownership
   * —`TransferOwnership`, o la degradacion del agregado—, no una revocacion de rol: solo esas saben si
   * la compania se queda sin un owner activo.
   */
  static isOwnershipRole(roleId: RoleId, ownerRoleId: RoleId): boolean {
    return roleId.equals(ownerRoleId);
  }
}
