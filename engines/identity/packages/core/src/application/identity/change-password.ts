import {
  DEFAULT_LOCKOUT_POLICY,
  LockoutRules,
  type Credential,
  type LockoutPolicy,
  type LockoutState,
} from "../../domain/credential/index.js";
import { UserId } from "../../domain/shared/index.js";
import { AuditEntry } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent, PasswordHasher } from "../shared/index.js";
import type { SessionRepository } from "../session/index.js";
import { runRevokeAllSessions } from "../session/revoke-all-sessions.js";
import { AuthenticationError } from "./errors.js";
import { requirePlainPassword } from "./plain-password.js";
import type { CredentialRepository, UserRepository, UserUnitOfWork } from "./ports.js";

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
  readonly correlationId?: string | undefined;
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
 * 3. Todo lo que decide y escribe corre adentro de `UserUnitOfWork.runLocked(userId)`: adentro se
 *    releen el usuario y la credencial, se exige que la credencial siga siendo la que se verifico
 *    afuera (S4, igual que `Login`) y se guarda el hash nuevo junto con la revocacion de todas las
 *    sesiones. Un fallo en cualquiera de las dos escrituras revierte las dos.
 * 4. Se revocan **todas** las sesiones del usuario (D33). Es la razon de ser de esta decision: si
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
    unitOfWork: UserUnitOfWork,
    users: UserRepository,
    credentials: CredentialRepository,
    sessions: SessionRepository,
    hasher: PasswordHasher,
    clock: Clock,
    input: ChangePasswordInput,
    audit?: AuditWriter,
    policy: LockoutPolicy = DEFAULT_LOCKOUT_POLICY,
  ): Promise<PasswordChangeResult> {
    const userId = new UserId(input.userId);

    try {
      LockoutRules.assertValid(policy);

      const currentPassword = requirePlainPassword(input.currentPassword, {
        missing: () => AuthenticationError.missingPassword("current"),
        invalid: () => AuthenticationError.invalidPassword("current"),
        tooLong: () => AuthenticationError.passwordTooLong("current"),
      });
      const newPassword = requirePlainPassword(input.newPassword, {
        missing: () => AuthenticationError.missingPassword("new"),
        invalid: () => AuthenticationError.invalidPassword("new"),
        tooLong: () => AuthenticationError.passwordTooLong("new"),
      });

      const credential = await credentials.findByUserId(userId);
      if (credential === null) {
        // Una cuenta sin credencial no puede probar la contrasena actual: es el mismo desenlace que
        // probarla mal, y decir "no tenes credencial" no le sirve a nadie mas que a un atacante.
        throw AuthenticationError.wrongPassword();
      }

      if (credential.isLockedAt(clock.now())) {
        throw AuthenticationError.wrongPassword();
      }

      if (!(await hasher.verify(currentPassword, credential.passwordHash))) {
        const lockState = await ChangePassword.recordFailedAttempt(
          unitOfWork,
          credentials,
          userId,
          credential,
          policy,
          clock,
        );

        if (lockState !== null && lockState.lockedUntil !== undefined) {
          await audit?.record(
            AuditEntry.accepted({
              action: "credential.locked",
              resourceType: "credential",
              resourceId: userId.value,
              occurredAt: clock.now().getTime(),
              correlationId: input.correlationId,
            }),
          );
        }

        throw AuthenticationError.wrongPassword();
      }

      // scrypt corre afuera del bloqueo (L11); lo que se verifica es la copia leida, y el bloqueo
      // exige abajo que la fila siga siendo esa antes de escribir.
      const passwordHash = await hasher.hash(newPassword);

      return await unitOfWork.runLocked(userId, async () => {
        const currentCredential = await credentials.findByUserId(userId);
        if (
          currentCredential === null ||
          currentCredential.passwordHash !== credential.passwordHash
        ) {
          throw AuthenticationError.wrongPassword();
        }

        // S3: el usuario se relee adentro del lock; una baja o suspension concurrente no puede dejar
        // que la contrasena cambie sobre la copia vieja.
        const currentUser = await users.findById(userId);
        if (currentUser === null || !currentUser.isActive) {
          throw AuthenticationError.wrongPassword();
        }

        const now = clock.now();
        if (currentCredential.isLockedAt(now)) {
          throw AuthenticationError.wrongPassword();
        }

        if (currentCredential.hasLockoutState) {
          await credentials.resetLockout(userId);
        }

        await credentials.save(
          currentCredential
            .withLockoutState({ failedAttempts: 0 })
            .withHash(hasher.algorithm, passwordHash, now),
        );

        const result = await runRevokeAllSessions(
          sessions,
          clock,
          { userId: userId.value, correlationId: input.correlationId },
          audit,
        );

        await audit?.record(
          AuditEntry.accepted({
            action: "password.changed",
            resourceType: "user",
            resourceId: userId.value,
            occurredAt: now.getTime(),
            actorUserId: userId.value,
            correlationId: input.correlationId,
          }),
        );

        return result;
      });
    } catch (error) {
      if (error instanceof AuthenticationError) {
        await audit?.record(
          AuditEntry.rejected({
            action: "password.changed",
            resourceType: "user",
            resourceId: userId.value,
            occurredAt: clock.now().getTime(),
            actorUserId: userId.value,
            correlationId: input.correlationId,
          }),
        );
      }

      throw error;
    }
  }

  private static async recordFailedAttempt(
    unitOfWork: UserUnitOfWork,
    credentials: CredentialRepository,
    userId: UserId,
    verified: Credential,
    policy: LockoutPolicy,
    clock: Clock,
  ): Promise<LockoutState | null> {
    return unitOfWork.runLocked(userId, async () => {
      const current = await credentials.findByUserId(userId);

      if (current === null || current.passwordHash !== verified.passwordHash) {
        return null;
      }

      return credentials.recordFailedAttempt(userId, clock.now(), policy);
    });
  }
}
