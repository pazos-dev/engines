import { MembershipError } from "../../domain/membership/index.js";
import { OwnershipError } from "../../domain/membership/index.js";
import type { Membership } from "../../domain/membership/index.js";
import { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
import type { ActorContextProps } from "../authorization/actor-context.js";
import { actorReferenceOf } from "../authorization/actor-context.js";
import { ActorContextError } from "../authorization/errors.js";
import type { UserRepository } from "../identity/ports.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent } from "../shared/index.js";
import { requireActiveCompany } from "./company-guard.js";
import { CompanyManagementError } from "./errors.js";
import {
  loadCompanyMemberships,
  persistChangedMemberships,
  requireActorMembership,
  requireMembership,
} from "./membership-collection.js";
import type { CompanyRepository, CompanyUnitOfWork, MembershipRepository } from "./ports.js";

/** La reactivacion: a quien se reactiva y quien la pide (S8, JD-B-011). */
export interface ReactivateMemberInput {
  readonly companyId: string;
  readonly ownerRoleId: string;
  readonly membershipId: string;
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
}

/** La membresia como quedo guardada: activa de nuevo. */
export interface ReactivateMemberResult {
  readonly membership: Membership;
  readonly events: readonly IdentityEvent[];
}

/**
 * Reactivar una membresia suspendida (S8, JD-B-011).
 *
 * Corre bajo el lock de la compania, exige compania activa y usa las mismas reglas de actor y
 * ownership que `SuspendMember`: un actor inactivo no reactiva y tocar a un owner exige ser owner
 * activo. No revoca ni emite sesiones: la persona tendra que entrar de nuevo.
 */
export class ReactivateMember {
  private constructor() {}

  static async execute(
    memberships: MembershipRepository,
    companies: CompanyRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: ReactivateMemberInput,
    audit?: AuditWriter,
    users?: UserRepository,
  ): Promise<ReactivateMemberResult> {
    const companyId = new CompanyId(input.companyId);
    const ownerRoleId = new RoleId(input.ownerRoleId);
    const membershipId = new MembershipId(input.membershipId);
    let actorUserId: string | undefined;

    try {
      return await unitOfWork.runLocked(companyId, async () => {
        await requireActiveCompany(companies, companyId);
        const actor = actorReferenceOf(input.actor, companyId);
        const collection = await loadCompanyMemberships(memberships, companyId, ownerRoleId, users);

        requireActorMembership(collection, actor);
        actorUserId = actor.userId.value;

        const next = collection.reactivate(membershipId, actor.membershipId);
        const reactivated = requireMembership(next, membershipId);

        await persistChangedMemberships(memberships, collection, next);

        const now = clock.now();
        await audit?.record(
          AuditEntry.accepted({
            action: "member.reactivated",
            resourceType: "membership",
            resourceId: reactivated.id.value,
            occurredAt: now.getTime(),
            actorUserId,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );

        return {
          membership: reactivated,
          events: IdentityEvents.of(),
        };
      });
    } catch (error) {
      if (
        error instanceof ActorContextError ||
        error instanceof OwnershipError ||
        error instanceof MembershipError ||
        error instanceof CompanyManagementError
      ) {
        await audit?.record(
          AuditEntry.rejected({
            action: "member.reactivated",
            resourceType: "membership",
            resourceId: membershipId.value,
            occurredAt: clock.now().getTime(),
            actorUserId,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );
      }

      throw error;
    }
  }
}
