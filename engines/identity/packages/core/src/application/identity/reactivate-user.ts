import { UserId } from "../../domain/shared/index.js";
import type { User } from "../../domain/user/index.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent } from "../shared/index.js";
import { UserLifecycleError } from "./errors.js";
import type { UserRepository, UserUnitOfWork } from "./ports.js";

/** El usuario a reactivar; el host ya autorizo la administracion de plataforma. */
export interface ReactivateUserInput {
  readonly userId: string;
  readonly correlationId?: string | undefined;
}

/** El usuario reactivado y la lista (vacia) de eventos del hecho. */
export interface ReactivateUserResult {
  readonly user: User;
  readonly events: readonly IdentityEvent[];
}

/**
 * Reactivar una cuenta suspendida a nivel plataforma (T3, S8).
 *
 * Corre bajo el bloqueo del usuario por la misma razon que suspender: la transicion no puede
 * cruzarse con un login. No revoca sesiones: una cuenta suspendida ya no deberia tenerlas, y si el
 * host quiere cerrar el acceso conserva el caso de uso de revocacion.
 */
export class ReactivateUser {
  private constructor() {}

  static async execute(
    unitOfWork: UserUnitOfWork,
    users: UserRepository,
    clock: Clock,
    input: ReactivateUserInput,
    audit?: AuditWriter,
  ): Promise<ReactivateUserResult> {
    const userId = new UserId(input.userId);

    return unitOfWork.runLocked(userId, async () => {
      const user = await users.findById(userId);
      if (user === null) {
        throw UserLifecycleError.notFound(userId);
      }

      const reactivated = user.reactivate();
      await users.update(reactivated);

      await audit?.record(
        AuditEntry.accepted({
          action: "user.reactivated",
          resourceType: "user",
          resourceId: reactivated.id.value,
          occurredAt: clock.now().getTime(),
          correlationId: input.correlationId,
        }),
      );

      return { user: reactivated, events: IdentityEvents.of() };
    });
  }
}
