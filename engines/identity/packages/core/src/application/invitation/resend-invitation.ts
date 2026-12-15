import { Invitation } from "../../domain/invitation/index.js";
import { CompanyId, INVITATION_TTL_MS, InvitationId } from "../../domain/shared/index.js";
import type { CompanyUnitOfWork } from "../company/index.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type {
  AuditWriter,
  Clock,
  IdGenerator,
  IdentityEvent,
  TokenGenerator,
} from "../shared/index.js";
import { InvitationManagementError } from "./errors.js";
import type { InvitationRepository } from "./ports.js";

/** A que invitacion de que compania se le emite un token nuevo. */
export interface ResendInvitationInput {
  readonly companyId: string;
  readonly invitationId: string;
  readonly correlationId?: string | undefined;
}

/** La invitacion que quedo pendiente y el secreto nuevo para que el host lo mande (D32). */
export interface ResendInvitationResult {
  readonly invitation: Invitation;
  readonly token: string;
  /**
   * `MemberInvited` por la invitacion **nueva**: reenviar emite otro token, asi que el hecho que
   * ocurrio es el mismo que el de invitar, con otro id. El token crudo no entra al evento (D36).
   */
  readonly events: readonly IdentityEvent[];
}

/**
 * Reenviar una invitacion: revocar la pendiente y emitir un token nuevo (S5, D19).
 *
 * **El asiento no se mueve, y por eso no se consulta el cupo.** Reenviar es para el invitado que
 * perdio el correo, no para sumar a alguien: una reserva se libera y la reposicion toma el mismo
 * lugar dentro de la misma unidad de trabajo bloqueada, asi que el total no cambia ni antes ni
 * despues. Leer `maxUsers` aca agregaria un rechazo que no existe —la compania puede estar por encima
 * del cupo, D25— y un numero que no decide nada.
 *
 * El bloqueo si es obligatorio (D16, L25): sin el, el revocar-y-emitir podria cruzarse con un alta
 * concurrente que ve el asiento libre en el medio.
 *
 * El token viejo muere con la revocacion: solo la fila nueva, pendiente, tiene el hash que se puede
 * presentar. Se emite una invitacion nueva en vez de reescribir la vieja para conservar cuantas veces
 * se reenvio, y el vencimiento se cuenta otra vez desde hoy (`INVITATION_TTL_MS`).
 *
 * Los desenlaces que rechaza el agregado —una invitacion ya aceptada, revocada o **vencida**— salen
 * con `InvitationError` (L17: primero vence y despues se revoca; reenviar una vencida dejaria escrito
 * "revocada" sobre algo que vencio).
 */
export class ResendInvitation {
  private constructor() {}

  static async execute(
    invitations: InvitationRepository,
    unitOfWork: CompanyUnitOfWork,
    tokens: TokenGenerator,
    ids: IdGenerator,
    clock: Clock,
    input: ResendInvitationInput,
    audit?: AuditWriter,
  ): Promise<ResendInvitationResult> {
    const companyId = new CompanyId(input.companyId);
    const invitationId = new InvitationId(input.invitationId);

    return unitOfWork.runLocked(companyId, async () => {
      const current = await invitations.findById(companyId, invitationId);

      if (current === null) {
        throw InvitationManagementError.unknownInvitation(companyId, invitationId);
      }

      const now = clock.now();
      const revoked = current.revoke(now);
      const issued = await tokens.issue();
      const replacement = new Invitation({
        id: new InvitationId(ids.newId()),
        companyId,
        email: current.email,
        roleIds: current.roleIds,
        expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
        tokenHash: issued.tokenHash,
      });

      await invitations.update(revoked);
      await invitations.insert(replacement);

      await audit?.record(
        AuditEntry.accepted({
          action: "invitation.resent",
          resourceType: "invitation",
          resourceId: replacement.id.value,
          occurredAt: now.getTime(),
          companyId: companyId.value,
          changes: [
            {
              field: "replaces",
              from: current.id.value,
              to: replacement.id.value,
            },
          ],
          correlationId: input.correlationId,
        }),
      );

      return {
        invitation: replacement,
        token: issued.token,
        events: IdentityEvents.of(
          IdentityEvents.memberInvited({
            companyId: replacement.companyId.value,
            invitationId: replacement.id.value,
            roleIds: replacement.roleIds.map((roleId) => roleId.value),
            expiresAt: replacement.expiresAt.getTime(),
            occurredAt: now.getTime(),
          }),
        ),
      };
    });
  }
}
