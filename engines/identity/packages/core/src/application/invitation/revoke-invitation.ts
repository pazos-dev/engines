import type { Invitation } from "../../domain/invitation/index.js";
import { CompanyId, InvitationId } from "../../domain/shared/index.js";
import type { CompanyUnitOfWork } from "../company/index.js";
import { AuditEntry } from "../shared/index.js";
import type { AuditWriter, Clock } from "../shared/index.js";
import { InvitationManagementError } from "./errors.js";
import type { InvitationRepository } from "./ports.js";

/** Que invitacion de que compania se revoca. */
export interface RevokeInvitationInput {
  readonly companyId: string;
  readonly invitationId: string;
  readonly correlationId?: string | undefined;
}

/** La invitacion como quedo guardada: revocada. */
export interface RevokeInvitationResult {
  readonly invitation: Invitation;
}

/**
 * Revocar una invitacion pendiente, que **libera el asiento reservado** (S15, D19).
 *
 * Es la unica operacion que devuelve un lugar sin que nadie entre, asi que corre adentro del bloqueo
 * de la compania (D16, L25): el lugar que libera lo puede tomar una invitacion concurrente, y las dos
 * tienen que ver el mismo conteo.
 *
 * No consulta `maxUsers`: liberar lugar nunca puede pasarse del cupo, y una lectura que no cambia
 * ninguna decision es una lectura que confunde.
 *
 * La transicion la decide el agregado (D30): revocar algo aceptado es `InvitationTransitionError` y
 * revocar una vencida es `InvitationExpiredError`, porque primero vence y despues se revoca (L17).
 */
export class RevokeInvitation {
  private constructor() {}

  static async execute(
    invitations: InvitationRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: RevokeInvitationInput,
    audit?: AuditWriter,
  ): Promise<RevokeInvitationResult> {
    const companyId = new CompanyId(input.companyId);
    const invitationId = new InvitationId(input.invitationId);

    return unitOfWork.runLocked(companyId, async () => {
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
          companyId: companyId.value,
          correlationId: input.correlationId,
        }),
      );

      return { invitation: revoked };
    });
  }
}
