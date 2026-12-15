import { OwnershipError } from "../../domain/membership/index.js";
import type { Membership } from "../../domain/membership/index.js";
import { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
import type { ActorContextProps } from "../authorization/actor-context.js";
import { actorReferenceOf } from "../authorization/actor-context.js";
import { ActorContextError } from "../authorization/errors.js";
import { AuditEntry } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent } from "../shared/index.js";
import type { UserRepository } from "../identity/ports.js";
import type { SessionRepository } from "../session/index.js";
import { requireActiveCompany } from "./company-guard.js";
import { CompanyManagementError } from "./errors.js";
import {
  loadCompanyMemberships,
  persistChangedMemberships,
  requireActorMembership,
  requireMembership,
} from "./membership-collection.js";
import type { CompanyRepository, CompanyUnitOfWork, MembershipRepository } from "./ports.js";
import { recordSessionRevocations, sessionRevokedEvents } from "./session-revocation.js";

/** La suspension: a quien se suspende y quien la pide (A2, A3, S20). */
export interface SuspendMemberInput {
  readonly companyId: string;
  /** El rol `owner` de la compania, por id: el motor no reconoce roles por nombre (D23). */
  readonly ownerRoleId: string;
  readonly membershipId: string;
  /** Quien suspende: se valida contra la coleccion de la compania, adentro del bloqueo (A2). */
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
}

/** La membresia como quedo guardada y las sesiones que la suspension tumbo. */
export interface SuspendMemberResult {
  readonly membership: Membership;
  readonly events: readonly IdentityEvent[];
}

/**
 * Suspender la membresia de una persona en una compania (S20, A2, A3, D26, D30).
 *
 * **No libera cupo.** Una membresia suspendida sigue ocupando su asiento (`occupiesSeat` es verdadero
 * para activa y suspendida), asi que este caso de uso no mira el cupo ni llama a `SeatLimitReader`:
 * suspender seria la forma obvia de esquivar el limite del plan. Solo la baja definitiva libera el
 * lugar, y eso es `RemoveMember`/`LeaveCompany`.
 *
 * Lo que si cambia es quien gobierna: una membresia suspendida conserva sus roles, pero no manda
 * (L15). Por eso la operacion se hace sobre la coleccion completa, adentro del bloqueo de la compania,
 * y las tres decisiones las toma `CompanyMemberships.suspend`: el actor tiene que estar activo, la
 * transicion la decide el agregado, y **tocar a un owner exige ser un owner activo** —un admin no
 * suspende a un owner ni aunque quede otro owner activo (A3)—. Al final la coleccion resultante
 * conserva el invariante de siempre: la compania no se queda sin gobierno.
 *
 * El actor entra como contexto (A2) y se resuelve contra la coleccion, no contra los permisos: quien
 * suspende no necesita una clave del catalogo, necesita ser parte activa de la compania y, si el
 * objetivo es un owner, ser owner.
 */
export class SuspendMember {
  private constructor() {}

  static async execute(
    memberships: MembershipRepository,
    sessions: SessionRepository,
    companies: CompanyRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: SuspendMemberInput,
    audit?: AuditWriter,
    users?: UserRepository,
  ): Promise<SuspendMemberResult> {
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

        const next = collection.suspend(membershipId, actor.membershipId);
        const suspended = requireMembership(next, membershipId);

        await persistChangedMemberships(memberships, collection, next);

        // S3/A4: la suspension pierde el acceso de verdad en la misma transaccion del lock. Se tumban
        // solo las sesiones de esta persona en esta compania; las de otras companias siguen vivas.
        const now = clock.now();
        const revoked = await sessions.revokeByCompanyAndUser(companyId, suspended.userId, now);

        await recordSessionRevocations(
          audit,
          revoked,
          now.getTime(),
          input.correlationId,
          actorUserId,
        );
        await audit?.record(
          AuditEntry.accepted({
            action: "member.suspended",
            resourceType: "membership",
            resourceId: suspended.id.value,
            occurredAt: now.getTime(),
            actorUserId,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );

        return {
          membership: suspended,
          events: sessionRevokedEvents(revoked, now.getTime()),
        };
      });
    } catch (error) {
      if (
        error instanceof ActorContextError ||
        error instanceof OwnershipError ||
        error instanceof CompanyManagementError
      ) {
        await audit?.record(
          AuditEntry.rejected({
            action: "member.suspended",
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
