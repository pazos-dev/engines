import { OwnershipError } from "../../domain/membership/index.js";
import { UserId } from "../../domain/shared/index.js";
import type { User } from "../../domain/user/index.js";
import { RevokeAllSessions } from "../session/index.js";
import type { SessionRepository } from "../session/index.js";
import { AuditEntry } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent } from "../shared/index.js";
import type { CompanyOwnerRoleReader, MembershipRepository } from "../company/index.js";
import { UserLifecycleError } from "./errors.js";
import type { UserRepository, UserUnitOfWork } from "./ports.js";
import { assertNotLastActiveOwner } from "./user-last-owner.js";

/** El usuario a suspender; el host ya autorizo la administracion de plataforma. */
export interface SuspendUserInput {
  readonly userId: string;
  readonly correlationId?: string | undefined;
}

/** El usuario suspendido, cuantas sesiones se revocaron y los eventos del hecho. */
export interface SuspendUserResult {
  readonly user: User;
  readonly revokedSessions: number;
  readonly events: readonly IdentityEvent[];
}

/**
 * Suspender una cuenta a nivel plataforma (T3, S3, S8, D33).
 *
 * Corre bajo `UserUnitOfWork.runLocked` para serializar contra login y refresh: un login simultaneo
 * que emite sesion para el usuario espera o la suspension la revoca despues en la misma transaccion.
 * Las sesiones del usuario se revocan adentro de esa unidad de trabajo (D33) y la cuenta no puede
 * ser el ultimo owner activo de ninguna compania.
 */
export class SuspendUser {
  private constructor() {}

  static async execute(
    unitOfWork: UserUnitOfWork,
    users: UserRepository,
    memberships: MembershipRepository,
    owners: CompanyOwnerRoleReader,
    sessions: SessionRepository,
    clock: Clock,
    input: SuspendUserInput,
    audit?: AuditWriter,
  ): Promise<SuspendUserResult> {
    const userId = new UserId(input.userId);

    try {
      return await unitOfWork.runLocked(userId, async () => {
        const user = await users.findById(userId);
        if (user === null) {
          throw UserLifecycleError.notFound(userId);
        }

        const suspended = user.suspend();

        await assertNotLastActiveOwner(memberships, owners, userId, (companyId) =>
          OwnershipError.lastActiveOwnerCannotBeSuspended(companyId),
        );

        await users.update(suspended);
        const now = clock.now();
        const { revokedSessions, events } = await RevokeAllSessions.execute(
          sessions,
          clock,
          { userId: userId.value, correlationId: input.correlationId },
          audit,
        );

        await audit?.record(
          AuditEntry.accepted({
            action: "user.suspended",
            resourceType: "user",
            resourceId: suspended.id.value,
            occurredAt: now.getTime(),
            correlationId: input.correlationId,
          }),
        );

        return { user: suspended, revokedSessions, events };
      });
    } catch (error) {
      if (error instanceof OwnershipError) {
        await audit?.record(
          AuditEntry.rejected({
            action: "user.suspended",
            resourceType: "user",
            resourceId: userId.value,
            occurredAt: clock.now().getTime(),
            correlationId: input.correlationId,
          }),
        );
      }

      throw error;
    }
  }
}
