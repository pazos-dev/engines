import type { PermissionCatalog } from "../../domain/permission/index.js";
import type { Role } from "../../domain/role/index.js";

/**
 * Las decisiones de escribir un rol: quien puede editarlo y con que claves (D17, S13).
 *
 * Vive aparte de los casos de uso porque son dos preguntas que se hacen dos veces —al crear y al
 * editar— y porque D17 las fija como politica y no como validacion de forma: la clave que el host no
 * registro no es una clave, y el rol base lo siembra el motor.
 */
export class RoleAuthoringRules {
  private constructor() {}

  /**
   * D17: los roles base (`owner`, `admin`, ...) los siembra el motor y el inquilino no los edita, ni el
   * nombre ni las claves.
   *
   * Si los pudiera reescribir, el rol que sostiene el gobierno de la compania quedaria en manos de
   * quien deberia estar limitado por el: un admin agrega una clave al rol `owner` y la escalada de D23
   * deja de existir sin que nadie asigne nada.
   */
  static isTenantEditable(role: Role): boolean {
    return !role.isSystem;
  }

  /**
   * D17: toda clave de un rol tiene que estar en el catalogo que el host registro. Devuelve la primera
   * que no esta —para poder nombrarla en el error— o `undefined` cuando estan todas.
   *
   * No se filtra ni se descarta la desconocida: guardar el rol sin ella seria conceder un subconjunto
   * distinto del que el host pidio, en silencio. Una clave retirada (D28) tampoco entra, porque `has`
   * es falso para ella y volver a asignarla es justo lo que el retiro impide.
   */
  static firstUnregisteredKey(
    catalog: PermissionCatalog,
    permissionKeys: readonly string[],
  ): string | undefined {
    return permissionKeys.find((permissionKey) => !catalog.has(permissionKey));
  }
}
