import type { PermissionKey } from "../../domain/shared/index.js";
import { AuthorizationError } from "./errors.js";
import type { PermissionContext } from "./permission-context.js";

/**
 * El contrato de autorizacion del core (D29).
 *
 * `can()` responde booleano y `require()` lanza; no hay una tercera forma. Los dos reciben el
 * contexto que `GetEffectivePermissions` resolvio **una vez** por request (L11): no leen la base, no
 * consultan el catalogo y no vuelven a unir roles. Un `can()` por chequeo contra los repositorios
 * seria una query por permiso, que es exactamente lo que D27 no quiere.
 *
 * Reglas que valen para los dos:
 *
 * - Una clave que el catalogo no registra responde `false` (y `require()` la nombra al negar), en vez
 *   de tirar un error que tumbaria la request. La fila de un permiso retirado sigue viva en
 *   `role_permission` (D28, D21): que no conceda no puede ademas romper el servidor.
 * - Un valor que ni siquiera es una clave tampoco concede: no se convierte en "permitido" ni se
 *   interpreta. Nunca se cae a un default por defecto que deje pasar.
 *
 * El guard de ruta HTTP —status code, cuerpo de la respuesta, redireccion— **no** entra al core: es
 * del host. Aca solo se decide y se nombra.
 */
export class Authorization {
  private constructor() {}

  /** Si el contexto de esta request concede la clave. Nunca tira por una clave desconocida. */
  static can(permissions: PermissionContext, permissionKey: string | PermissionKey): boolean {
    return permissions.has(permissionKey);
  }

  /**
   * Exige la clave o lanza `AuthorizationError`.
   *
   * El mensaje nombra el permiso que falta y nada mas: ni el conjunto completo del actor, ni la
   * compania (D29).
   */
  static require(permissions: PermissionContext, permissionKey: string | PermissionKey): void {
    if (!permissions.has(permissionKey)) {
      throw AuthorizationError.missing(permissionKey);
    }
  }
}
