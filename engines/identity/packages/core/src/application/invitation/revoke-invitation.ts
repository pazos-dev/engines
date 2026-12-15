import type { InvitationView } from "../../domain/invitation/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, InvitationId } from "../../domain/shared/index.js";
import type { ActorContextPorts, ActorContextProps } from "../authorization/actor-context.js";
import { resolveActorContext } from "../authorization/actor-context.js";
import type { CompanyPermissionRepository } from "../authorization/ports.js";
import type {
  CompanyRepository,
  CompanyRoleReader,
  CompanyUnitOfWork,
  MembershipRepository,
} from "../company/index.js";
import { requireActiveCompany } from "../company/company-guard.js";
import type { UserRepository } from "../identity/ports.js";
import { AuditEntry } from "../shared/index.js";
import type { AuditWriter, Clock } from "../shared/index.js";
import { InvitationManagementError } from "./errors.js";
import type { InvitationRepository } from "./ports.js";

/** Que invitacion de que compania se revoca y quien lo pide (A2). */
export interface RevokeInvitationInput {
  readonly companyId: string;
  readonly invitationId: string;
  /** Quien revoca: se resuelve adentro del bloqueo, igual que en las demas mutaciones (A2). */
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
}

/** La invitacion como quedo guardada: revocada, con su instante y el emisor original. */
export interface RevokeInvitationResult {
  readonly invitation: InvitationView;
}

/**
 * Revocar una invitacion pendiente, que **libera el asiento reservado** (S15, S19, D19).
 *
 * Es la unica operacion que devuelve un lugar sin que nadie entre, asi que corre adentro del bloqueo
 * de la compania (D16, L25): el lugar que libera lo puede tomar una invitacion concurrente, y las dos
 * tienen que ver el mismo conteo. El actor se resuelve adentro del bloqueo (A2): sin contexto, con una
 * membresia inactiva o con un contexto de otra compania no se revoca nada.
 *
 * No consulta `maxUsers`: liberar lugar nunca puede pasarse del cupo, y una lectura que no cambia
 * ninguna decision es una lectura que confunde.
 *
 * La transicion la decide el agregado (D30): revocar algo aceptado es `InvitationTransitionError` y
 * revocar una vencida es `InvitationExpiredError`, porque primero vence y despues se revoca (L17).
 * `revoke(now)` deja escrito el instante en `revoked_at` (S9, T11).
 */
export class RevokeInvitation {
  private constructor() {}

  static async execute(
    memberships: MembershipRepository,
    roles: CompanyRoleReader,
    invitations: InvitationRepository,
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    companies: CompanyRepository,
    users: UserRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: RevokeInvitationInput,
    audit?: AuditWriter,
  ): Promise<RevokeInvitationResult> {
    const companyId = new CompanyId(input.companyId);
    const invitationId = new InvitationId(input.invitationId);
    const ports: ActorContextPorts = { users, memberships, roles, companyPermissions, catalog };
    let actorUserId: string | undefined;

    try {
      return await unitOfWork.runLocked(companyId, async () => {
        await requireActiveCompany(companies, companyId);
        const actor = await resolveActorContext(ports, input.actor, companyId);
        actorUserId = actor.userId.value;
        const current = await invitations.findById(companyId, invitationId);

        if (current === null) {
          throw InvitationManagementError.unknownInvitation(companyId, invitationId);
        }

        const now = clock.now();
        const revoked = current.revoke(now);

        await invitations.update(revoked);

        await audit?.record(
          AuditEntry.accepted({
            action: "invitation.revoked",
            resourceType: "invitation",
            resourceId: revoked.id.value,
            occurredAt: now.getTime(),
            actorUserId: actor.userId.value,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );

        return { invitation: revoked.toView() };
      });
    } catch (error) {
      await audit?.record(
        AuditEntry.rejected({
          action: "invitation.revoked",
          resourceType: "invitation",
          resourceId: invitationId.value,
          occurredAt: clock.now().getTime(),
          actorUserId,
          companyId: companyId.value,
          correlationId: input.correlationId,
        }),
      );

      throw error;
    }
  }
}
