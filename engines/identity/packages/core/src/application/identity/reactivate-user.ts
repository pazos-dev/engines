import { UserId } from "../../domain/shared/index.js";
import type { User } from "../../domain/user/index.js";
import { IdentityEvents } from "../shared/index.js";
import type { IdentityEvent } from "../shared/index.js";
import { UserLifecycleError } from "./errors.js";
import type { UserRepository, UserUnitOfWork } from "./ports.js";

/** El usuario a reactivar; el host ya autorizo la administracion de plataforma. */
export interface ReactivateUserInput {
  readonly userId: string;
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
    input: ReactivateUserInput,
  ): Promise<ReactivateUserResult> {
    const userId = new UserId(input.userId);

    return unitOfWork.runLocked(userId, async () => {
      const user = await users.findById(userId);
      if (user === null) {
        throw UserLifecycleError.notFound(userId);
      }

      const reactivated = user.reactivate();
      await users.update(reactivated);

      return { user: reactivated, events: IdentityEvents.of() };
    });
  }
}
