import { UserId } from "../../domain/shared/index.js";
import type { Clock, IdentityEvent, PasswordHasher } from "../shared/index.js";
import { RevokeAllSessions, type SessionRepository } from "../session/index.js";
import { AuthenticationError } from "./errors.js";
import { requirePlainPassword } from "./plain-password.js";
import type { CredentialRepository } from "./ports.js";

/**
 * Lo que manda el host para cambiar la contrasena.
 *
 * El `userId` es el del actor y lo resuelve el host a partir de la sesion que ya valido: nunca sale
 * del cuerpo del request, o cualquiera cambiaria la contrasena de otro.
 */
export interface ChangePasswordInput {
  readonly userId: string;
  readonly currentPassword: string;
  readonly newPassword: string;
}

/** Lo que devuelve el cambio: cuantas sesiones quedo sin vida (D33). */
export interface PasswordChangeResult {
  readonly revokedSessions: number;
  /**
   * Los `SessionRevoked` de D33. Se reenvian tal como los devuelve `RevokeAllSessions`: el hecho es
   * el mismo y rearmarlos aca seria una segunda copia de la misma descripcion (D36).
   */
  readonly events: readonly IdentityEvent[];
}

/**
 * Cambio de contrasena con la contrasena actual como prueba (S1, S8, D33).
 *
 * Tres reglas que no son de forma:
 *
 * 1. La contrasena actual se verifica contra el hash guardado. Sin eso, una sesion robada alcanza
 *    para quedarse con la cuenta cambiandole la contrasena.
 * 2. El hash nuevo se calcula **antes** de escribir (L11): el costo de scrypt no corre adentro de
 *    una escritura ni de una transaccion.
 * 3. Se revocan **todas** las sesiones del usuario (D33). Es la razon de ser de esta decision: si
 *    la contrasena cambia porque la cuenta estaba comprometida y las sesiones viejas siguen vivas,
 *    quien entro sigue adentro y el cambio no arreglo nada. El host tiene que pedir un login nuevo.
 *
 * Ausente e invalida se distinguen para las dos contrasenas (L13) y se dice cual de las dos falto.
 * El resultado no lleva ni el hash ni la contrasena: lo unico que el host necesita saber es que la
 * sesion que tiene en la mano ya no sirve.
 */
export class ChangePassword {
  private constructor() {}

  static async execute(
    credentials: CredentialRepository,
    sessions: SessionRepository,
    hasher: PasswordHasher,
    clock: Clock,
    input: ChangePasswordInput,
  ): Promise<PasswordChangeResult> {
    const userId = new UserId(input.userId);
    const currentPassword = requirePlainPassword(input.currentPassword, {
      missing: () => AuthenticationError.missingPassword("current"),
      invalid: () => AuthenticationError.invalidPassword("current"),
    });
    const newPassword = requirePlainPassword(input.newPassword, {
      missing: () => AuthenticationError.missingPassword("new"),
      invalid: () => AuthenticationError.invalidPassword("new"),
    });

    const credential = await credentials.findByUserId(userId);
    if (credential === null) {
      // Una cuenta sin credencial no puede probar la contrasena actual: es el mismo desenlace que
      // probarla mal, y decir "no tenes credencial" no le sirve a nadie mas que a un atacante.
      throw AuthenticationError.wrongPassword();
    }

    if (!(await hasher.verify(currentPassword, credential.passwordHash))) {
      throw AuthenticationError.wrongPassword();
    }

    const now = clock.now();
    const passwordHash = await hasher.hash(newPassword);
    await credentials.save(credential.withHash(hasher.algorithm, passwordHash, now));

    const { revokedSessions, events } = await RevokeAllSessions.execute(sessions, clock, {
      userId: userId.value,
    });

    return { revokedSessions, events };
  }
}
