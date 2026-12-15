import { OwnershipError } from "../../domain/membership/index.js";
import type { Membership } from "../../domain/membership/index.js";
import { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent } from "../shared/index.js";
import type { UserRepository } from "../identity/ports.js";
import type { SessionRepository } from "../session/index.js";
import { requireActiveCompany } from "./company-guard.js";
import { CompanyManagementError } from "./errors.js";
import {
  loadCompanyMemberships,
  persistChangedMemberships,
  requireMembership,
} from "./membership-collection.js";
import type { CompanyRepository, CompanyUnitOfWork, MembershipRepository } from "./ports.js";
import { recordSessionRevocations, sessionRevokedEvents } from "./session-revocation.js";

/** Quien se va: su membresia en la compania que abandona. */
export interface LeaveCompanyInput {
  readonly companyId: string;
  /** El rol `owner` de la compania, por id: el motor no reconoce roles por nombre (D23). */
  readonly ownerRoleId: string;
  readonly membershipId: string;
  readonly correlationId?: string | undefined;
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
    sessions: SessionRepository,
    companies: CompanyRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: LeaveCompanyInput,
    audit?: AuditWriter,
    users?: UserRepository,
  ): Promise<LeaveCompanyResult> {
    const companyId = new CompanyId(input.companyId);
    const ownerRoleId = new RoleId(input.ownerRoleId);
    const membershipId = new MembershipId(input.membershipId);
    let leavingUserId: string | undefined;

    try {
      return await unitOfWork.runLocked(companyId, async () => {
        await requireActiveCompany(companies, companyId);
        const collection = await loadCompanyMemberships(memberships, companyId, ownerRoleId, users);
        leavingUserId = collection.find(membershipId)?.userId.value;
        const next = collection.leave(membershipId);
        const left = requireMembership(next, membershipId);

        await persistChangedMemberships(memberships, collection, next);

        const now = clock.now();
        const revoked = await sessions.revokeByCompanyAndUser(companyId, left.userId, now);

        await recordSessionRevocations(
          audit,
          revoked,
          now.getTime(),
          input.correlationId,
          leavingUserId,
        );
        await audit?.record(
          AuditEntry.accepted({
            action: "member.removed",
            resourceType: "membership",
            resourceId: left.id.value,
            occurredAt: now.getTime(),
            actorUserId: leavingUserId,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );

        return {
          membership: left,
          events: IdentityEvents.of(
            IdentityEvents.memberRemoved({
              companyId: left.companyId.value,
              membershipId: left.id.value,
              userId: left.userId.value,
              occurredAt: now.getTime(),
            }),
            ...sessionRevokedEvents(revoked, now.getTime()),
          ),
        };
      });
    } catch (error) {
      if (error instanceof OwnershipError || error instanceof CompanyManagementError) {
        await audit?.record(
          AuditEntry.rejected({
            action: "member.removed",
            resourceType: "membership",
            resourceId: membershipId.value,
            occurredAt: clock.now().getTime(),
            actorUserId: leavingUserId,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );
      }

      throw error;
    }
  }
}
