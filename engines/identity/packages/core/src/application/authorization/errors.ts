import { PermissionKey } from "../../domain/shared/index.js";
import type { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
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

/**
 * Raiz de los errores de administrar roles (S6, S13, D17, D20, D23).
 *
 * Cada desenlace tiene nombre propio porque el host responde distinto: un rol que no esta en la
 * compania se resuelve releyendo; un rol de sistema no se toca y no se reintenta; y una negativa por
 * escalada es una decision de seguridad, no un error de forma.
 *
 * **Ningun mensaje enumera los permisos del actor.** `RoleEscalationDeniedError` nombra el rol que se
 * quiso escribir, asignar o quitar, y nada mas: repetir el conjunto del actor convierte el error en un
 * mapa de privilegios en un log (D37) y en la respuesta que recibe quien esta probando (D23).
 */
export class RoleManagementError extends ApplicationError {
  /**
   * El rol no esta **en esa compania**: no hay fila con ese id para ese inquilino (D35).
   *
   * No distingue "no existe" de "es de otra compania": los dos son el mismo hecho para quien actua
   * ahi, y separarlos le contaria a quien prueba identificadores que roles existen (L15).
   */
  static notFound(companyId: CompanyId, roleId: RoleId): RoleManagementError {
    return new RoleManagementError(
      `company ${companyId.value} has no role with the id ${roleId.value}`,
      "RoleNotFoundError",
    );
  }

  /**
   * D17: los roles base los siembra el motor y el inquilino no los edita, ni el nombre ni las claves.
   *
   * Nombra el rol porque quien llama ya lo tiene: el error dice cual se nego, no por que otro camino
   * se puede hacer.
   */
  static systemRoleNotEditable(name: string): RoleManagementError {
    return new RoleManagementError(
      `${name} is a system role and cannot be renamed or have its permissions changed`,
      "SystemRoleNotEditableError",
    );
  }

  /**
   * D23: el conjunto de claves del rol no esta dentro del conjunto efectivo del actor.
   *
   * Uno solo para escribir claves, asignar y quitar: los tres caminos cambian lo que alguien puede
   * hacer, y los tres preguntan lo mismo —conjuntos de claves, nunca el nombre ni el id del rol—. El
   * mensaje nombra el rol y **no** enumera los permisos del actor.
   */
  static escalationDenied(roleName: string): RoleManagementError {
    return new RoleManagementError(
      `${roleName} has permissions the actor does not have`,
      "RoleEscalationDeniedError",
    );
  }

  /**
   * D22: el rol `owner` no se quita por la api de roles. Sacarlo es una operacion de ownership
   * —`TransferOwnership`, o la degradacion del agregado—, que es la que sabe si la compania se queda
   * sin un owner activo y si quien actua manda sobre el ownership.
   */
  static ownershipRoleNotRevocable(name: string): RoleManagementError {
    return new RoleManagementError(
      `${name} is the ownership role: revoke it through the ownership operations`,
      "OwnershipRoleNotRevocableError",
    );
  }

  /** La membresia no esta en la compania: el rol se asigna dentro de un inquilino (D35, D23). */
  static unknownMembership(companyId: CompanyId, membershipId: MembershipId): RoleManagementError {
    return new RoleManagementError(
      `company ${companyId.value} has no membership with the id ${membershipId.value}`,
      "MembershipNotFoundError",
    );
  }
}

/**
 * Raiz de los errores de desactivar y habilitar permisos de una compania (S17, D21).
 *
 * Una clave desconocida no llega hasta aca: la rechaza el catalogo con su propio error
 * (`UnknownPermissionKeyError`), porque "esa clave no existe" no es una decision de la compania.
 */
export class PermissionManagementError extends ApplicationError {
  /**
   * D21: el host marco la clave `disableable: false`, asi que la compania no la puede ocultar. Sin
   * estas claves la compania se quedaria sin forma de revertir sus propias decisiones.
   */
  static notDisableable(permissionKey: PermissionKey): PermissionManagementError {
    return new PermissionManagementError(
      `permission ${permissionKey.value} cannot be disabled by the company`,
      "PermissionNotDisableableError",
    );
  }
}
