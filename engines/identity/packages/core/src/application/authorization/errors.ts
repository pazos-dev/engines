import { PermissionKey } from "../../domain/shared/index.js";
import { ApplicationError } from "../shared/index.js";

/**
 * Raiz de los errores de la autorizacion (D29).
 *
 * Tres desenlaces y ninguno mas: falta un permiso, el contexto que se quiso armar no es un contexto,
 * o las filas contra las que se planifico la sincronizacion no son filas (D28).
 *
 * **`PermissionDeniedError` nombra la clave que falta y nada mas.** Ni el conjunto de permisos del
 * actor, ni la compania, ni el usuario. Un mensaje que repita todo lo que el actor si puede hacer es
 * un mapa de privilegios en un log (D37), y una respuesta HTTP que lo repita se lo entrega a quien
 * esta probando.
 */
export class AuthorizationError extends ApplicationError {
  /** Falta el permiso: `can()` respondio `false` y `require()` lo nombra. */
  static missing(permissionKey: unknown): AuthorizationError {
    return new AuthorizationError(
      `the actor is missing the permission ${namedKey(permissionKey)}`,
      "PermissionDeniedError",
    );
  }

  /**
   * El contexto de permisos se armo con algo que no es un contexto: sin catalogo, con una lista de
   * claves que no es una lista, con una entrada que no es texto o con un id de membresia `null`.
   *
   * Es distinto de "vino vacio": un contexto sin permisos es un contexto valido y niega todo. Esto
   * es lo otro —un valor presente pero invalido— y se rechaza en vez de degradarse a "sin permisos",
   * que seria conceder o negar por accidente (L13).
   */
  static invalidContext(field: string, value: unknown): AuthorizationError {
    return new AuthorizationError(
      `a permission context needs a valid ${field}, got ${String(value)}`,
      "InvalidPermissionContextError",
    );
  }

  /** Una fila de `permission` que no se puede clasificar no se planifica: se rechaza. */
  static invalidStoredRow(value: unknown): AuthorizationError {
    return new AuthorizationError(
      `not a stored permission row: ${String(value)}`,
      "InvalidStoredPermissionRowError",
    );
  }

  /**
   * La tabla tiene dos filas para la misma clave. Planificar contra eso daria dos ordenes
   * contradictorias para la misma fila, asi que el error es del que leyo, no del catalogo.
   */
  static duplicateStoredKey(permissionKey: string): AuthorizationError {
    return new AuthorizationError(
      `the stored permissions hold ${permissionKey} more than once`,
      "DuplicateStoredPermissionKeyError",
    );
  }
}

/**
 * El texto con el que se nombra la clave faltante.
 *
 * Una clave valida se nombra tal cual. Cualquier otra cosa —`undefined`, un objeto, una lista— no es
 * una clave, y en vez de imprimir lo que `String` inventaria se dice eso: el mensaje no puede
 * romperse por el argumento que lo provocó.
 */
function namedKey(permissionKey: unknown): string {
  if (typeof permissionKey === "string" && permissionKey.trim() !== "") {
    return permissionKey;
  }

  return permissionKey instanceof PermissionKey
    ? permissionKey.value
    : "a permission key that is not a non-empty string";
}
