import { Credential } from "../../domain/credential/index.js";
import type { Clock, PasswordHasher, TokenGenerator } from "../shared/index.js";
import { RevokeAllSessions, type SessionRepository } from "../session/index.js";
import { requireChallengeToken } from "./challenge-token.js";
import { PasswordResetError } from "./errors.js";
import { requirePlainPassword } from "./plain-password.js";
import type { CredentialRepository, IdentityChallengeRepository, UserRepository } from "./ports.js";

/** Lo que manda el host: el token del correo y la contrasena nueva, en texto plano. */
export interface ResetPasswordInput {
  readonly token: string;
  readonly newPassword: string;
}

/** Lo que devuelve el canje: cuantas sesiones quedaron sin vida (D33). */
export interface ResetPasswordResult {
  readonly revokedSessions: number;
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
 * 3. La contrasena se hashea **antes** de escribir (L11): el costo de scrypt no corre adentro de una
 *    escritura ni de una transaccion.
 * 4. Se guarda el hash nuevo con el algoritmo del hasher. Si la cuenta no tenia credencial —un
 *    invitado que nunca entro, D40— se crea: la recuperacion tambien es la primera contrasena.
 * 5. Se revocan **todas** las sesiones del usuario, reusando `RevokeAllSessions` y no una copia: una
 *    contrasena nueva con sesiones viejas vivas es exactamente el bug que D33 existe para evitar. El
 *    caso tipico es el de la cuenta comprometida, donde el atacante ya tiene una sesion abierta.
 *
 * El estado del usuario **no** se mira: una cuenta suspendida puede arreglar su contrasena y seguir
 * afuera, porque quien la deja entrar es `Login` y no este caso de uso. Negarse aca obligaria a
 * reactivar primero para poder recuperar la cuenta.
 *
 * El desafio se marca consumido al final, despues de la escritura del hash y de la revocacion: si
 * algo falla en el medio, el enlace sigue vivo y el usuario puede reintentar en vez de quedar con la
 * contrasena vieja y el token quemado. El adaptador envuelve las escrituras en una transaccion (T14).
 */
export class ResetPassword {
  private constructor() {}

  static async execute(
    users: UserRepository,
    credentials: CredentialRepository,
    challenges: IdentityChallengeRepository,
    sessions: SessionRepository,
    hasher: PasswordHasher,
    tokens: TokenGenerator,
    clock: Clock,
    input: ResetPasswordInput,
  ): Promise<ResetPasswordResult> {
    const token = requireChallengeToken(input.token, {
      missing: () => PasswordResetError.missingToken(),
      invalid: () => PasswordResetError.invalidToken(),
    });
    const newPassword = requirePlainPassword(input.newPassword, {
      missing: () => PasswordResetError.missingPassword(),
      invalid: () => PasswordResetError.invalidPassword(),
    });

    const tokenHash = await tokens.hash(token);
    const record = await challenges.findByTokenHash(tokenHash, "reset_password");

    if (record === null) {
      throw PasswordResetError.unknownChallenge();
    }

    const now = clock.now();
    const consumed = record.challenge.consume(now, "reset_password");

    const user = await users.findById(record.userId);
    if (user === null) {
      throw PasswordResetError.unknownUser();
    }

    const passwordHash = await hasher.hash(newPassword);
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

    const { revokedSessions } = await RevokeAllSessions.execute(sessions, clock, {
      userId: user.id.value,
    });

    await challenges.markConsumed({ userId: record.userId, challenge: consumed });

    return { revokedSessions };
  }
}
