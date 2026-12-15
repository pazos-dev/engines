import { OwnershipError } from "../../domain/membership/index.js";
import { UserId } from "../../domain/shared/index.js";
import type { User } from "../../domain/user/index.js";
import { RevokeAllSessions } from "../session/index.js";
import type { SessionRepository } from "../session/index.js";
import type { Clock, IdentityEvent } from "../shared/index.js";
import type { CompanyOwnerRoleReader, MembershipRepository } from "../company/index.js";
import { UserLifecycleError } from "./errors.js";
import type { UserRepository, UserUnitOfWork } from "./ports.js";
import { assertNotLastActiveOwner } from "./user-last-owner.js";

/** El usuario a eliminar; el host ya autorizo la administracion de plataforma. */
export interface DeleteUserInput {
  readonly userId: string;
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
  ): Promise<DeleteUserResult> {
    const userId = new UserId(input.userId);

    return unitOfWork.runLocked(userId, async () => {
      const user = await users.findById(userId);
      if (user === null) {
        throw UserLifecycleError.notFound(userId);
      }

      const deleted = user.delete();

      await assertNotLastActiveOwner(memberships, owners, userId, (companyId) =>
        OwnershipError.lastActiveOwnerCannotBeDeleted(companyId),
      );

      await users.update(deleted);
      const { revokedSessions, events } = await RevokeAllSessions.execute(sessions, clock, {
        userId: userId.value,
      });

      return { user: deleted, revokedSessions, events };
    });
  }
}
