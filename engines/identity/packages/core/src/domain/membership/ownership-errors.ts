import { DomainError } from "../shared/errors/domain-error.js";
import type { CompanyId } from "../shared/value-objects/company-id.js";

/**
 * Raiz de los errores de los invariantes del owner (S18, D22).
 *
 * Son reglas puras sobre una coleccion de membresias: la compania nunca queda sin un owner activo,
 * el ultimo no abandona ni es degradado, un `admin` no toca al owner, y la transferencia es una
 * operacion explicita. Ninguna consulta a la base: el bloqueo por compania es de la aplicacion
 * (D16, D24).
 */
export class OwnershipError extends DomainError {
  static noActiveOwner(): OwnershipError {
    return new OwnershipError(
      "a company must always keep at least one active owner",
      "NoActiveOwnerError",
    );
  }

  static lastActiveOwnerCannotLeave(): OwnershipError {
    return new OwnershipError(
      "the last active owner cannot leave the company; transfer ownership first",
      "LastActiveOwnerCannotLeaveError",
    );
  }

  static lastActiveOwnerCannotBeRemoved(): OwnershipError {
    return new OwnershipError(
      "the last active owner cannot be removed; transfer ownership first",
      "LastActiveOwnerCannotBeRemovedError",
    );
  }

  static lastActiveOwnerCannotBeDemoted(): OwnershipError {
    return new OwnershipError(
      "the last active owner cannot be demoted; transfer ownership first",
      "LastActiveOwnerCannotBeDemotedError",
    );
  }

  static lastActiveOwnerCannotBeSuspended(companyId: CompanyId): OwnershipError {
    return new OwnershipError(
      `the user is the last active owner of company ${companyId.value}; transfer ownership first`,
      "LastActiveOwnerCannotBeSuspendedError",
    );
  }

  static lastActiveOwnerCannotBeDeleted(companyId: CompanyId): OwnershipError {
    return new OwnershipError(
      `the user is the last active owner of company ${companyId.value}; transfer ownership first`,
      "LastActiveOwnerCannotBeDeletedError",
    );
  }

  static adminCannotChangeOwner(): OwnershipError {
    return new OwnershipError(
      "an admin cannot remove, suspend or demote an owner",
      "AdminCannotChangeOwnerError",
    );
  }

  /**
   * Una baja o una suspension la autoriza alguien activo, sea quien sea el objetivo. La comprobacion
   * corre antes de mirar al objetivo: si dependiera de quien le toca, un actor suspendido o removido
   * podria disponer de los miembros que no son owners (A2, A3).
   */
  static inactiveActor(): OwnershipError {
    return new OwnershipError(
      "a member who is not active cannot remove or suspend another member",
      "InactiveActorError",
    );
  }

  /**
   * Una membresia suspendida conserva el rol `owner`, pero no gobierna: quien no esta activo no
   * decide sobre el ownership de los demas. Sin esto, suspender a un owner no le quita el mando.
   */
  static inactiveActorCannotChangeOwner(): OwnershipError {
    return new OwnershipError(
      "an owner who is not active cannot remove, suspend or demote another owner",
      "InactiveActorCannotChangeOwnerError",
    );
  }

  /**
   * Dos membresias del mismo usuario en la misma compania contarian el cupo dos veces y le darian
   * dos juegos de roles a una sola persona.
   */
  static duplicateMembershipForUser(value: unknown): OwnershipError {
    return new OwnershipError(
      `company already has a membership for user ${String(value)}`,
      "DuplicateMembershipForUserError",
    );
  }

  static notAnOwner(value: unknown): OwnershipError {
    return new OwnershipError(
      `membership ${String(value)} does not hold the owner role`,
      "NotAnOwnerError",
    );
  }

  static transferRequiresOwner(): OwnershipError {
    return new OwnershipError(
      "only an active owner can transfer ownership",
      "OwnershipTransferRequiresOwnerError",
    );
  }

  static transferTargetNotActive(): OwnershipError {
    return new OwnershipError(
      "ownership can only be transferred to an active membership",
      "OwnershipTransferTargetNotActiveError",
    );
  }

  static transferTargetAlreadyOwner(): OwnershipError {
    return new OwnershipError(
      "the membership that receives the ownership already holds the owner role",
      "OwnershipTransferTargetAlreadyOwnerError",
    );
  }

  static unknownMembership(value: unknown): OwnershipError {
    return new OwnershipError(`unknown membership ${String(value)}`, "UnknownMembershipError");
  }

  static duplicateMembership(value: unknown): OwnershipError {
    return new OwnershipError(
      `membership ${String(value)} appears twice in the same company`,
      "DuplicateMembershipError",
    );
  }

  static mixedCompanies(): OwnershipError {
    return new OwnershipError(
      "a company team holds the memberships of one company only",
      "MixedCompanyMembershipsError",
    );
  }

  static invalidMemberships(value: unknown): OwnershipError {
    return new OwnershipError(
      `memberships must be a list, got ${String(value)}`,
      "InvalidMembershipsError",
    );
  }

  static invalidMembership(value: unknown): OwnershipError {
    return new OwnershipError(`not a membership: ${String(value)}`, "InvalidMembershipError");
  }

  static invalidOwnerRoleId(value: unknown): OwnershipError {
    return new OwnershipError(`not a role id: ${String(value)}`, "InvalidOwnerRoleIdError");
  }
}
