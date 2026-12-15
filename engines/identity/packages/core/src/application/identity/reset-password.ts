import { Credential } from "../../domain/credential/index.js";
import { AuditEntry } from "../shared/index.js";
import type {
  AuditWriter,
  Clock,
  IdentityEvent,
  PasswordHasher,
  TokenGenerator,
} from "../shared/index.js";
import type { SessionRepository } from "../session/index.js";
import { runRevokeAllSessions } from "../session/revoke-all-sessions.js";
import { requireChallengeToken } from "./challenge-token.js";
import { PasswordResetError } from "./errors.js";
import { requirePlainPassword } from "./plain-password.js";
import type {
  CredentialRepository,
  IdentityChallengeRepository,
  UserRepository,
  UserUnitOfWork,
} from "./ports.js";

/** Lo que manda el host: el token del correo y la contrasena nueva, en texto plano. */
export interface ResetPasswordInput {
  readonly token: string;
  readonly newPassword: string;
  readonly correlationId?: string | undefined;
}

/** Lo que devuelve el canje: cuantas sesiones quedaron sin vida (D33). */
export interface ResetPasswordResult {
  readonly revokedSessions: number;
  readonly events: readonly IdentityEvent[];
}

/**
 * Canjear el enlace de recuperacion por una contrasena nueva (D31, D33).
 *
 * El orden importa y es el mismo de `ChangePassword`:
 *
 * 1. El token y la contrasena se validan antes de tocar un puerto: ausente e invalido son errores
 *    distintos en los dos casos (L13).
 * 2. El token se hashea y se busca el desafio de **recuperacion**; el proposito filtra en el puerto
 *    y el agregado lo vuelve a exigir al consumir. Un token de verificacion de correo, uno
 *    desconocido, uno vencido y uno ya consumido no llegan a escribir nada: son el mismo desenlace
 *    desde afuera —"este enlace no sirve"— y el usuario pide uno nuevo.
 * 3. Se reclama el desafio con `consumeOnce` dentro del lock del usuario. La lectura previa solo
 *    obtiene el `userId` para poder tomar ese lock; la escritura condicionada decide la carrera y
 *    devuelve `null` si otro proceso gano, el enlace vencio o ya estaba consumido. El instante se
 *    lee adentro del lock, asi que la expiracion se valida con el reloj del punto de serializacion
 *    y no con una copia vieja de antes de esperar el bloqueo.
 * 4. La contrasena se hashea fuera del lock (L11) y se guarda con el algoritmo del hasher. Si la
 *    cuenta no tenia credencial —un invitado que nunca entro, D40— se crea.
 * 5. La reclamacion, la credencial y la revocacion corren en la misma unidad de trabajo bloqueada:
 *    un corte revierte el enlace y las dos escrituras juntas.
 * 6. Se revocan **todas** las sesiones del usuario, reusando `RevokeAllSessions` y no una copia.
 *
 * El estado del usuario **no** se mira: una cuenta suspendida puede arreglar su contrasena y seguir
 * afuera, porque quien la deja entrar es `Login` y no este caso de uso.
 */
export class ResetPassword {
  private constructor() {}

  static async execute(
    unitOfWork: UserUnitOfWork,
    users: UserRepository,
    credentials: CredentialRepository,
    challenges: IdentityChallengeRepository,
    sessions: SessionRepository,
    hasher: PasswordHasher,
    tokens: TokenGenerator,
    clock: Clock,
    input: ResetPasswordInput,
    audit?: AuditWriter,
  ): Promise<ResetPasswordResult> {
    let auditUserId: string | undefined;

    try {
      const token = requireChallengeToken(input.token, {
        missing: () => PasswordResetError.missingToken(),
        invalid: () => PasswordResetError.invalidToken(),
      });
      const newPassword = requirePlainPassword(input.newPassword, {
        missing: () => PasswordResetError.missingPassword(),
        invalid: () => PasswordResetError.invalidPassword(),
        tooLong: () => PasswordResetError.passwordTooLong(),
      });

      const tokenHash = await tokens.hash(token);
      const record = await challenges.findByTokenHash(tokenHash, "reset_password");
      auditUserId = record?.userId.value;

      if (record === null) {
        throw PasswordResetError.unknownChallenge();
      }

      const passwordHash = await hasher.hash(newPassword);

      return await unitOfWork.runLocked(record.userId, async () => {
        const now = clock.now();
        const user = await users.findById(record.userId);
        if (user === null) {
          throw PasswordResetError.unknownUser();
        }

        auditUserId = user.id.value;
        const claimed = await challenges.consumeOnce(tokenHash, "reset_password", now);
        if (claimed === null) {
          throw PasswordResetError.unknownChallenge();
        }

        const stored = await credentials.findByUserId(user.id);
        await credentials.save(
          stored === null
            ? new Credential({
                userId: user.id,
                passwordHash,
                algorithm: hasher.algorithm,
                updatedAt: now,
              })
            : stored.withHash(hasher.algorithm, passwordHash, now),
        );

        const result = await runRevokeAllSessions(
          sessions,
          clock,
          { userId: user.id.value, correlationId: input.correlationId },
          audit,
        );

        await audit?.record(
          AuditEntry.accepted({
            action: "password.reset",
            resourceType: "user",
            resourceId: user.id.value,
            occurredAt: now.getTime(),
            actorUserId: user.id.value,
            correlationId: input.correlationId,
          }),
        );

        return result;
      });
    } catch (error) {
      await audit?.record(
        AuditEntry.rejected({
          action: "password.reset",
          resourceType: "user",
          resourceId: auditUserId ?? "unknown",
          occurredAt: clock.now().getTime(),
          actorUserId: auditUserId,
          correlationId: input.correlationId,
        }),
      );

      throw error;
    }
  }
}
