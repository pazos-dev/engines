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
 * Raiz de los errores del contexto de actor (A2, S18).
 *
 * Son los cuatro desenlaces de una escritura de privilegios que no puede decir quien la pide: falta el
 * contexto, la membresia declarada no es la del actor en esa compania, la membresia no esta activa, o el
 * contexto es de otra compania. Cada uno tiene nombre propio porque el host responde distinto: un
 * contexto ausente es un error de integracion suyo; una membresia inactiva es un acceso que ya se
 * perdio; una compania distinta es un intento de operar en otro inquilino (D35).
 *
 * Ningun mensaje enumera los permisos del actor (D37): el error dice que falta el actor, no que puede
 * hacer.
 */
export class ActorContextError extends ApplicationError {
  /** No hay contexto, o le falta un id: sin actor no se concede ni se modifica nada (A2). */
  static missing(field?: string): ActorContextError {
    return new ActorContextError(
      field === undefined
        ? "an operation that grants or modifies privileges needs the actor context"
        : `the actor context needs a ${field}`,
      "ActorContextRequiredError",
    );
  }

  /**
   * La membresia declarada no es la del actor en esa compania.
   *
   * Un unico error para "no existe" y para "es de otro usuario": los dos son el mismo hecho —el id no
   * identifica al actor ahi— y separarlos le contaria a quien prueba membresias cuales existen (L15).
   */
  static unknownMembership(companyId: CompanyId, membershipId: MembershipId): ActorContextError {
    return new ActorContextError(
      `the actor has no membership ${membershipId.value} in company ${companyId.value}`,
      "ActorMembershipNotFoundError",
    );
  }

  /** El contexto de permisos y la membresia no son de la misma persona o de la misma membresia (L13). */
  static membershipMismatch(): ActorContextError {
    return new ActorContextError(
      "the actor context and its membership do not belong to the same user",
      "ActorMembershipMismatchError",
    );
  }

  /** L15/S3: el usuario del actor esta suspendido o dado de baja y no puede operar. */
  static inactiveUser(): ActorContextError {
    return new ActorContextError("the user of the actor is not active", "ActorUserNotActiveError");
  }

  /** L15: una membresia suspendida o dada de baja no actua, ni para administrar privilegios. */
  static inactive(): ActorContextError {
    return new ActorContextError(
      "the membership of the actor is not active",
      "ActorMembershipInactiveError",
    );
  }

  /** D35: el contexto es de otra compania, asi que el objetivo no es alcanzable desde ahi (L15). */
  static companyMismatch(): ActorContextError {
    return new ActorContextError(
      "the actor context belongs to another company",
      "ActorCompanyMismatchError",
    );
  }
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

  /**
   * A3: solo un owner activo entrega el rol `owner`. El conjunto de claves no alcanza para decidirlo —un
   * admin con todas las claves sigue sin poder cambiar de dueno la compania—, asi que la negativa tiene
   * nombre propio y no se confunde con la escalada de claves de D23.
   */
  static ownershipGrantRequiresOwner(name: string): RoleManagementError {
    return new RoleManagementError(
      `${name} is the ownership role: only an active owner can grant or revoke it`,
      "OwnershipGrantRequiresOwnerError",
    );
  }

  /**
   * A3: el rol `owner` no se reescribe por la api de roles, ni siquiera por un owner.
   *
   * Su conjunto de claves es la plantilla que el host sembro al crear la compania (T1): cambiarlo desde
   * el inquilino es cambiar el alcance del gobierno sin pasar por ninguna regla del ownership. La
   * proteccion no depende de `isSystem`, que es una marca del sembrado y no la razon de la negativa.
   */
  static ownershipRoleNotEditable(name: string): RoleManagementError {
    return new RoleManagementError(
      `${name} is the ownership role: its permissions come from the company template`,
      "OwnershipRoleNotEditableError",
    );
  }

  /** A3: el rol `owner` no se borra, ni siquiera cuando la marca de sistema no esta puesta. */
  static ownershipRoleNotDeletable(name: string): RoleManagementError {
    return new RoleManagementError(
      `${name} is the ownership role and cannot be deleted`,
      "OwnershipRoleNotDeletableError",
    );
  }

  /**
   * A3/S9: una invitacion no entrega el rol `owner`.
   *
   * El invitado todavia no es nadie en la compania y su aceptacion no pasa por ninguna regla del
   * ownership —ni por la transferencia, ni por el ultimo owner activo—, asi que el gobierno se entrega
   * sobre una membresia que existe, por `AssignRole` o por `TransferOwnership` (T11 persiste quien
   * invito, y hasta entonces la unica respuesta segura es que no).
   */
  static ownershipRoleNotInvitable(name: string): RoleManagementError {
    return new RoleManagementError(
      `${name} is the ownership role: an invitation cannot grant the ownership`,
      "OwnershipRoleNotInvitableError",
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

  /**
   * A2/S2: el actor no tiene la clave, asi que no decide si la compania la concede.
   *
   * Vale para desactivar y para habilitar. Desactivar una clave que no se tiene es disponer del acceso
   * de otro, y habilitarla es conceder un privilegio que el actor no alcanza: los dos son la misma
   * escalada por la puerta del catalogo de la compania (D21, D23).
   */
  static escalationDenied(permissionKey: PermissionKey): PermissionManagementError {
    return new PermissionManagementError(
      `the actor does not hold ${permissionKey.value}, so it cannot change whether the company grants it`,
      "PermissionEscalationDeniedError",
    );
  }
}
