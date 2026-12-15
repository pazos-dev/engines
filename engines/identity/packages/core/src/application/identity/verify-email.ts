import type { User } from "../../domain/user/index.js";
import type { Clock, TokenGenerator } from "../shared/index.js";
import { requireChallengeToken } from "./challenge-token.js";
import { EmailVerificationError } from "./errors.js";
import type { IdentityChallengeRepository, UserRepository, UserUnitOfWork } from "./ports.js";

/** Lo que manda el host: el token crudo que viajo en el correo (D32). */
export interface VerifyEmailInput {
  readonly token: string;
}

/**
 * Lo que devuelve la verificacion.
 *
 * El usuario verificado y nada mas: el token ya lo tenia el host, no se repite y no hay transporte
 * que involucrar (D32). Los eventos de T13 (`EmailVerified`) entran aca sin cambiar la firma.
 */
export interface VerifyEmailResult {
  readonly user: User;
}

/**
 * Verificar el correo con el token que llego por correo (D31, D32, D40).
 *
 * El caso de uso no confia en el token: lo hashea con `TokenGenerator` y busca por ese hash, igual
 * que una sesion (D39). El token crudo nunca se guarda y nunca entra al agregado.
 *
 * Orden de los desenlaces, que es el de la seguridad:
 *
 * 1. La forma del token se valida antes de tocar un puerto: ausente e invalida son dos errores
 *    distintos (L13).
 * 2. Un hash que no corresponde a ningun desafio de **verificacion** se rechaza con un solo error.
 *    Un token de recuperacion presentado aca cae en el mismo desenlace, porque el proposito filtra
 *    en el puerto y el agregado lo vuelve a exigir.
 * 3. El usuario se lee por el id del desafio y se verifica con `User.verifyEmail(now)`: un correo
 *    ya verificado y un usuario dado de baja mueren en el agregado, no en un `if` de aca.
 * 4. El claim y la actualizacion del usuario corren adentro de `UserUnitOfWork.runLocked(userId)`:
 *    `consumeOnce` reclama el desafio en una sola escritura condicionada con el instante leido
 *    adentro del lock. Si devuelve `null`, el caso de uso responde el mismo rechazo opaco: el puerto
 *    no promete distinguir vencido de usado.
 * 5. La escritura del usuario comparte la transaccion del claim: un fallo al guardar el usuario
 *    revierte el desafio y no lo quema, y dos requests concurrentes no pueden consumirlo dos veces.
 */
export class VerifyEmail {
  private constructor() {}

  static async execute(
    unitOfWork: UserUnitOfWork,
    users: UserRepository,
    challenges: IdentityChallengeRepository,
    tokens: TokenGenerator,
    clock: Clock,
    input: VerifyEmailInput,
  ): Promise<VerifyEmailResult> {
    const token = requireChallengeToken(input.token, {
      missing: () => EmailVerificationError.missingToken(),
      invalid: () => EmailVerificationError.invalidToken(),
    });

    const tokenHash = await tokens.hash(token);
    const record = await challenges.findByTokenHash(tokenHash, "verify_email");

    if (record === null) {
      throw EmailVerificationError.unknownChallenge();
    }

    return unitOfWork.runLocked(record.userId, async () => {
      const now = clock.now();
      const user = await users.findById(record.userId);
      if (user === null) {
        throw EmailVerificationError.unknownUser();
      }

      const claimed = await challenges.consumeOnce(tokenHash, "verify_email", now);
      if (claimed === null) {
        throw EmailVerificationError.unknownChallenge();
      }

      const verified = user.verifyEmail(now);
      await users.update(verified);

      return { user: verified };
    });
  }
}
