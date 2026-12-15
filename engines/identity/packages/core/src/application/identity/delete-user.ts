import { OwnershipError } from "../../domain/membership/index.js";
import { UserId } from "../../domain/shared/index.js";
import type { User } from "../../domain/user/index.js";
import { runRevokeAllSessions } from "../session/revoke-all-sessions.js";
import type { SessionRepository } from "../session/index.js";
import { AuditEntry } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent } from "../shared/index.js";
import type { CompanyOwnerRoleReader, MembershipRepository } from "../company/index.js";
import { UserLifecycleError } from "./errors.js";
import type { UserRepository, UserUnitOfWork } from "./ports.js";
import {
  assertMembershipScopeUnchanged,
  assertNotLastActiveOwner,
  membershipCompanyIds,
  OwnershipLockScopeChangedError,
} from "./user-last-owner.js";
import { runLockedForUser } from "./user-lock.js";

/** El usuario a eliminar; el host ya autorizo la administracion de plataforma. */
export interface DeleteUserInput {
  readonly userId: string;
  readonly correlationId?: string | undefined;
}

/** El usuario eliminado, cuantas sesiones se revocaron y los eventos del hecho. */
export interface DeleteUserResult {
  readonly user: User;
  readonly revokedSessions: number;
  readonly events: readonly IdentityEvent[];
}

/**
 * Dar de baja una cuenta a nivel plataforma (T3, S3, S8, D33, D41).
 *
 * El agregado `User.delete` anonimiza el correo y conserva la fila para el historial; las
 * membresias no se tocan (D41). Corre bajo el lock del usuario, revoca todas sus sesiones en la
 * misma transaccion (D33) y se niega si dejaria alguna compania sin owner activo.
 */
export class DeleteUser {
  private constructor() {}

  static async execute(
    unitOfWork: UserUnitOfWork,
    users: UserRepository,
    memberships: MembershipRepository,
    owners: CompanyOwnerRoleReader,
    sessions: SessionRepository,
    clock: Clock,
    input: DeleteUserInput,
    audit?: AuditWriter,
  ): Promise<DeleteUserResult> {
    const userId = new UserId(input.userId);

    const maxScopeAttempts = 5;

    for (let attempt = 0; ; attempt += 1) {
      const companyIds = await membershipCompanyIds(memberships, userId);

      try {
        return await runLockedForUser(unitOfWork, userId, companyIds, async () => {
          await assertMembershipScopeUnchanged(memberships, userId, companyIds);
          const user = await users.findById(userId);
          if (user === null) {
            throw UserLifecycleError.notFound(userId);
          }

          const changed = user.delete();

          await assertNotLastActiveOwner(
            memberships,
            users,
            owners,
            userId,
            companyIds,
            (companyId) => OwnershipError.lastActiveOwnerCannotBeDeleted(companyId),
          );

          await users.update(changed);
          const now = clock.now();
          const { revokedSessions, events } = await runRevokeAllSessions(
            sessions,
            clock,
            { userId: userId.value, correlationId: input.correlationId },
            audit,
          );

          await audit?.record(
            AuditEntry.accepted({
              action: "user.deleted",
              resourceType: "user",
              resourceId: changed.id.value,
              occurredAt: now.getTime(),
              correlationId: input.correlationId,
            }),
          );

          return { user: changed, revokedSessions, events };
        });
      } catch (error) {
        if (error instanceof OwnershipLockScopeChangedError) {
          if (attempt + 1 < maxScopeAttempts) {
            continue;
          }

          throw error;
        }

        if (error instanceof OwnershipError) {
          await audit?.record(
            AuditEntry.rejected({
              action: "user.deleted",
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
}
