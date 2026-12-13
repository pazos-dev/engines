import type { RoleId } from "../shared/value-objects/role-id.js";
import type { Membership } from "./membership.js";

/**
 * Reglas del owner (S18, D22).
 *
 * Cada predicado es la pregunta que las operaciones de `CompanyMemberships` hacian con un `if` de
 * dos condiciones. El agregado decide que error lanza; aca vive la decision: quien es owner, quien
 * manda sobre el ownership y cuando la compania se queda sin gobierno.
 *
 * Puras y sin estado: el rol `owner` se reconoce por id, nunca por nombre (D23), asi que el id entra
 * como argumento en vez de guardarse.
 */
export class OwnershipRules {
  private constructor() {}

  /** Tiene el rol `owner`. */
  static isOwner(membership: Membership, ownerRoleId: RoleId): boolean {
    return membership.hasRole(ownerRoleId);
  }

  /**
   * Tiene el rol y esta activa: es el unico owner que cuenta para el invariante.
   *
   * Suspender conserva los roles pero saca a la membresia del gobierno (L15), asi que un owner
   * suspendido no sostiene la compania.
   */
  static isActiveOwner(membership: Membership, ownerRoleId: RoleId): boolean {
    return membership.isActive && OwnershipRules.isOwner(membership, ownerRoleId);
  }

  /**
   * Es el ultimo owner activo que queda, contando los owner activos de la compania.
   *
   * El numero entra como argumento porque "el ultimo" no se contesta mirando una membresia: la
   * coleccion ya sabe cuantos owner activos tiene.
   */
  static isLastActiveOwner(
    membership: Membership,
    ownerRoleId: RoleId,
    activeOwnerCount: number,
  ): boolean {
    return OwnershipRules.isActiveOwner(membership, ownerRoleId) && activeOwnerCount === 1;
  }

  /** Conserva el rol `owner` pero no esta activa: no gobierna a nadie, ni siquiera a otro owner. */
  static isInactiveOwner(membership: Membership, ownerRoleId: RoleId): boolean {
    return OwnershipRules.isOwner(membership, ownerRoleId) && !membership.isActive;
  }

  /**
   * Puede disponer del ownership de otros: bajar, degradar o transferir.
   *
   * Es el unico lugar donde se decide quien manda sobre el owner. Si un dia el gobierno del
   * ownership admite otro rol, se cambia aca y no en cada operacion del agregado.
   */
  static canGovernOwners(actor: Membership, ownerRoleId: RoleId): boolean {
    return OwnershipRules.isActiveOwner(actor, ownerRoleId);
  }
}
