import type { Membership } from "../../domain/membership/index.js";
import { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
import { IdentityEvents } from "../shared/index.js";
import type { Clock, IdentityEvent } from "../shared/index.js";
import {
  loadCompanyMemberships,
  persistChangedMemberships,
  requireMembership,
} from "./membership-collection.js";
import type { CompanyUnitOfWork, MembershipRepository } from "./ports.js";

/** Quien se va: su membresia en la compania que abandona. */
export interface LeaveCompanyInput {
  readonly companyId: string;
  /** El rol `owner` de la compania, por id: el motor no reconoce roles por nombre (D23). */
  readonly ownerRoleId: string;
  readonly membershipId: string;
}

/** La membresia como quedo guardada: dada de baja. */
export interface LeaveCompanyResult {
  readonly membership: Membership;
  /**
   * `MemberRemoved`, el mismo evento que la baja por mano de otro: la membresia quedo dada de baja y
   * quien la consuma no necesita distinguir el camino (D36).
   */
  readonly events: readonly IdentityEvent[];
}

/**
 * Baja pedida por el propio miembro (S18, D22).
 *
 * El `Clock` del host entra por parametro desde T13: el evento que este caso de uso devuelve lleva el
 * instante del hecho, y el core no lee el reloj (L20).
 *
 * Es la misma baja definitiva que `RemoveMember` —libera el asiento— con una diferencia que no es de
 * forma: nadie mas decide. Por eso no hay `actorMembershipId`: la membresia que se va **es** la de
 * quien pide, y recibir un actor separado seria invitar a que un request diera de baja a otro
 * pasandose a si mismo como actor.
 *
 * El unico limite es el del dominio: el ultimo owner activo no abandona la compania, porque la
 * dejaria sin gobierno; primero transfiere. Esa regla la decide `CompanyMemberships.leave` sobre la
 * coleccion completa, cargada adentro del bloqueo de la compania (D24).
 */
export class LeaveCompany {
  private constructor() {}

  static async execute(
    memberships: MembershipRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: LeaveCompanyInput,
  ): Promise<LeaveCompanyResult> {
    const companyId = new CompanyId(input.companyId);
    const ownerRoleId = new RoleId(input.ownerRoleId);
    const membershipId = new MembershipId(input.membershipId);

    return unitOfWork.runLocked(companyId, async () => {
      const collection = await loadCompanyMemberships(memberships, companyId, ownerRoleId);
      const next = collection.leave(membershipId);
      const left = requireMembership(next, membershipId);

      await persistChangedMemberships(memberships, collection, next);

      return {
        membership: left,
        events: IdentityEvents.of(
          IdentityEvents.memberRemoved({
            companyId: left.companyId.value,
            membershipId: left.id.value,
            userId: left.userId.value,
            occurredAt: clock.now().getTime(),
          }),
        ),
      };
    });
  }
}
