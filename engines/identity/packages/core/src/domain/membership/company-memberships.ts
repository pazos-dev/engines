import type { UserId } from "../shared/value-objects/user-id.js";
import { MembershipId } from "../shared/value-objects/membership-id.js";
import { RoleId } from "../shared/value-objects/role-id.js";
import { Membership } from "./membership.js";
import { OwnershipError } from "./ownership-errors.js";
import { OwnershipRules } from "./ownership-rules.js";

export interface CompanyMembershipsProps {
  readonly memberships: readonly Membership[];
  /** El rol `owner` de la compania: los invariantes se deciden por id, nunca por nombre (D23). */
  readonly ownerRoleId: RoleId;
  /**
   * Usuarios cuyo estado no es `active`: una membresia activa de un usuario suspendido o eliminado
   * conserva el rol pero no cuenta como owner usable (T23, JD-A-002).
   */
  readonly inactiveUserIds?: readonly UserId[];
}

/**
 * Las membresias de una compania, con los invariantes del owner como operaciones explicitas
 * (S18, D22).
 *
 * Es una regla de dominio pura: no consulta ni escribe nada. El caso de uso carga las membresias
 * bajo el bloqueo de la compania (D16, D24), aplica la operacion y persiste el resultado. Cada
 * operacion devuelve una coleccion nueva: la original no cambia, asi una transaccion que falla no
 * deja el estado a medio camino.
 *
 * Se asume que la coleccion entra cumpliendo el invariante (`assertHasActiveOwner` esta para
 * verificarlo al cargar) y cada operacion permitida lo conserva.
 */
export class CompanyMemberships {
  readonly memberships: readonly Membership[];
  readonly ownerRoleId: RoleId;
  readonly inactiveUserIds: readonly UserId[];

  constructor(props: CompanyMembershipsProps) {
    if (!(props.ownerRoleId instanceof RoleId)) {
      throw OwnershipError.invalidOwnerRoleId(props.ownerRoleId);
    }

    const memberships = CompanyMemberships.normalize(props.memberships);

    this.memberships = memberships;
    this.ownerRoleId = props.ownerRoleId;
    this.inactiveUserIds = Object.freeze([...(props.inactiveUserIds ?? [])]);
    Object.freeze(this);
  }

  get activeOwners(): readonly Membership[] {
    return this.memberships.filter(
      (membership) =>
        OwnershipRules.isActiveOwner(membership, this.ownerRoleId) &&
        !this.isInactiveUser(membership.userId),
    );
  }

  isInactiveUser(userId: UserId): boolean {
    return this.inactiveUserIds.some((known) => known.equals(userId));
  }

  find(membershipId: MembershipId): Membership | undefined {
    return this.memberships.find((known) => known.id.equals(membershipId));
  }

  assertHasActiveOwner(): void {
    if (this.activeOwners.length === 0) {
      throw OwnershipError.noActiveOwner();
    }
  }

  /** Baja pedida por el propio miembro. El ultimo owner activo no puede irse. */
  leave(membershipId: MembershipId): CompanyMemberships {
    const membership = this.require(membershipId);

    if (this.isInactiveUser(membership.userId)) {
      throw OwnershipError.inactiveActor();
    }

    if (OwnershipRules.isLastActiveOwner(membership, this.ownerRoleId, this.activeOwners.length)) {
      throw OwnershipError.lastActiveOwnerCannotLeave();
    }

    return this.replacing(membership.remove());
  }

  /** Baja ejecutada por otro miembro: un `admin` no toca al owner (D22). */
  remove(membershipId: MembershipId, actorMembershipId: MembershipId): CompanyMemberships {
    const target = this.require(membershipId);
    const actor = this.require(actorMembershipId);

    // Quien autoriza una baja tiene que estar activo, decida sobre un owner o sobre un miembro
    // (S18): la comprobacion corre antes de mirar al objetivo, porque un actor suspendido o
    // removido no gobierna nada, y si dependiera de quien le toca volveria a mandar sobre los
    // miembros que no son owners.
    if (!actor.isActive || this.isInactiveUser(actor.userId)) {
      throw OwnershipError.inactiveActor();
    }

    if (OwnershipRules.isOwner(target, this.ownerRoleId)) {
      this.assertActorGovernsOwners(actor);

      if (OwnershipRules.isLastActiveOwner(target, this.ownerRoleId, this.activeOwners.length)) {
        throw OwnershipError.lastActiveOwnerCannotBeRemoved();
      }
    }

    return this.replacing(target.remove());
  }

  /**
   * Suspension ejecutada por otro miembro (S20, A3, D22, D30).
   *
   * Suspender no libera cupo (D26), pero cambia quien gobierna (L15): la membresia conserva el rol
   * `owner` y deja de contar como owner activo. Por eso la operacion vive aca y no en el caso de uso:
   * necesita la coleccion entera, la transicion del agregado y las dos reglas del ownership.
   *
   * Las tres condiciones, en este orden:
   *
   * 1. el actor esta activo —quien no esta activo no cambia membresias, ni las de los miembros que no
   *    son owners—;
   * 2. la transicion la decide `Membership.suspend()` (D30), asi que suspender algo ya suspendido o ya
   *    dado de baja es un error del agregado;
   * 3. **A3**: tocar a un owner exige ser un owner activo, y eso se decide por el rol asignado, nunca
   *    por el conjunto de permisos. Un admin con todas las claves sigue sin poder suspender a un owner
   *    aunque otro owner activo siga en la compania.
   *
   * Al final la coleccion resultante se pregunta por el invariante de siempre: la compania no se queda
   * sin gobierno (S18).
   */
  suspend(membershipId: MembershipId, actorMembershipId: MembershipId): CompanyMemberships {
    const target = this.require(membershipId);
    const actor = this.require(actorMembershipId);

    if (!actor.isActive || this.isInactiveUser(actor.userId)) {
      throw OwnershipError.inactiveActor();
    }

    const next = this.replacing(target.suspend());

    if (OwnershipRules.isOwner(target, this.ownerRoleId)) {
      this.assertActorGovernsOwners(actor);
    }

    next.assertHasActiveOwner();

    return next;
  }

  /**
   * Reactivar una membresia suspendida (S8, JD-B-011).
   *
   * Misma guarda de actor que suspender: quien no esta activo no cambia membresias y tocar a un owner
   * exige ser owner activo (A3). La transicion legal la decide `Membership.reactivate` (D30).
   */
  reactivate(membershipId: MembershipId, actorMembershipId: MembershipId): CompanyMemberships {
    const target = this.require(membershipId);
    const actor = this.require(actorMembershipId);

    if (!actor.isActive || this.isInactiveUser(actor.userId)) {
      throw OwnershipError.inactiveActor();
    }

    const next = this.replacing(target.reactivate());

    if (OwnershipRules.isOwner(target, this.ownerRoleId)) {
      this.assertActorGovernsOwners(actor);
    }

    next.assertHasActiveOwner();

    return next;
  }

  /** Quita el rol `owner` de una membresia, que sigue en la compania con sus otros roles. */
  demote(membershipId: MembershipId, actorMembershipId: MembershipId): CompanyMemberships {
    const target = this.require(membershipId);
    const actor = this.require(actorMembershipId);

    if (!OwnershipRules.isOwner(target, this.ownerRoleId)) {
      throw OwnershipError.notAnOwner(target.id);
    }

    this.assertActorGovernsOwners(actor);

    if (OwnershipRules.isLastActiveOwner(target, this.ownerRoleId, this.activeOwners.length)) {
      throw OwnershipError.lastActiveOwnerCannotBeDemoted();
    }

    return this.replacing(target.revokeRole(this.ownerRoleId));
  }

  /**
   * Transferencia explicita (S18, D22): el owner que transfiere deja de serlo y quien recibe pasa a
   * serlo, en una sola operacion. Sumar un owner sin que el anterior se baje es asignar el rol
   * `owner`, que es otra operacion.
   */
  transferOwnership(
    toMembershipId: MembershipId,
    actorMembershipId: MembershipId,
  ): CompanyMemberships {
    const actor = this.require(actorMembershipId);
    const target = this.require(toMembershipId);

    if (!OwnershipRules.canGovernOwners(actor, this.ownerRoleId)) {
      throw OwnershipError.transferRequiresOwner();
    }

    if (this.isInactiveUser(actor.userId)) {
      throw OwnershipError.inactiveActor();
    }

    if (!target.isActive || this.isInactiveUser(target.userId)) {
      throw OwnershipError.transferTargetNotActive();
    }

    if (OwnershipRules.isOwner(target, this.ownerRoleId)) {
      throw OwnershipError.transferTargetAlreadyOwner();
    }

    return this.replacing(target.assignRole(this.ownerRoleId)).replacing(
      actor.revokeRole(this.ownerRoleId),
    );
  }

  /**
   * La negativa del que no manda sobre el owner (D22): un owner suspendido conserva el rol, pero el
   * mando exige estar activo, y un `admin` no toca al owner.
   */
  private assertActorGovernsOwners(actor: Membership): void {
    if (
      OwnershipRules.canGovernOwners(actor, this.ownerRoleId) &&
      !this.isInactiveUser(actor.userId)
    ) {
      return;
    }

    if (
      OwnershipRules.isOwner(actor, this.ownerRoleId) &&
      (!actor.isActive || this.isInactiveUser(actor.userId))
    ) {
      throw OwnershipError.inactiveActorCannotChangeOwner();
    }

    throw OwnershipError.adminCannotChangeOwner();
  }

  private require(membershipId: MembershipId): Membership {
    const membership = membershipId instanceof MembershipId ? this.find(membershipId) : undefined;

    if (membership === undefined) {
      throw OwnershipError.unknownMembership(membershipId);
    }

    return membership;
  }

  private replacing(membership: Membership): CompanyMemberships {
    return new CompanyMemberships({
      memberships: this.memberships.map((known) =>
        known.id.equals(membership.id) ? membership : known,
      ),
      ownerRoleId: this.ownerRoleId,
      inactiveUserIds: this.inactiveUserIds,
    });
  }

  /**
   * Una coleccion mal armada no se recoge en silencio: dos membresias del mismo id duplicarian
   * cupo, y una membresia de otra compania mezclaria dos inquilinos en la misma regla.
   */
  private static normalize(memberships: unknown): readonly Membership[] {
    if (!Array.isArray(memberships)) {
      throw OwnershipError.invalidMemberships(memberships);
    }

    const unique: Membership[] = [];
    let companyId: string | undefined;

    for (const membership of memberships) {
      if (!(membership instanceof Membership)) {
        throw OwnershipError.invalidMembership(membership);
      }

      companyId ??= membership.companyId.value;

      if (membership.companyId.value !== companyId) {
        throw OwnershipError.mixedCompanies();
      }

      if (unique.some((known) => known.id.equals(membership.id))) {
        throw OwnershipError.duplicateMembership(membership.id);
      }

      if (unique.some((known) => known.userId.equals(membership.userId))) {
        throw OwnershipError.duplicateMembershipForUser(membership.userId);
      }

      unique.push(membership);
    }

    return Object.freeze(unique);
  }
}
