import { IdentityChallenge } from "../../domain/challenge/index.js";
import { Email, RESET_PASSWORD_TTL_MS } from "../../domain/shared/index.js";
import { AuditEntry } from "../shared/index.js";
import type { AuditWriter, Clock, TokenGenerator } from "../shared/index.js";
import type { IdentityChallengeRepository, UserRepository } from "./ports.js";

/** Lo que manda el host: el correo de quien dice haber olvidado su contrasena. */
export interface RequestPasswordResetInput {
  readonly email: string;
  readonly correlationId?: string | undefined;
}

/**
 * Lo que devuelve el pedido: el token crudo para que el host lo mande, o `null` si no hay nada que
 * mandar (D32).
 *
 * El campo esta siempre, con `null` cuando no hay token, para que la forma de la respuesta sea la
 * misma en los dos desenlaces. `null` y no una propiedad ausente porque un objeto sin la clave se
 * distingue de uno con ella en cualquier serializacion.
 */
export interface PasswordResetRequestResult {
  readonly token: string | null;
}

/**
 * Pedir un enlace de recuperacion de contrasena (D31, D32).
 *
 * **La regla que corta la enumeracion de cuentas**: una cuenta que existe y esta activa emite un
 * desafio y devuelve el token; una cuenta que no existe, que esta suspendida o que fue dada de baja
 * devuelve la misma forma, sin token, y no escribe nada. El host responde siempre lo mismo —"si esa
 * direccion tiene cuenta, te mandamos un correo"— porque si los dos casos se distinguieran, este
 * endpoint seria un padron de usuarios: cualquiera probaria direcciones y sabria quien esta dado de
 * alta. Por eso tambien se emite un token de relleno en el camino sin cuenta: el trabajo de emitir
 * es el mismo, y lo unico que cambia es que ese token no se guarda ni se manda.
 *
 * Un unico desafio vivo por usuario (D31). Antes de insertar el nuevo se borran los del mismo
 * proposito, asi que un enlace viejo deja de servir en el mismo acto: dos enlaces vivos serian dos
 * llaves y el usuario no tendria como saber cual sigue valiendo.
 *
 * El plazo son 30 minutos (`RESET_PASSWORD_TTL_MS`, T7) y lo fija el reloj del host, no el dominio.
 * El core no manda el correo: el transporte es del host (D32), y por eso aca no hay ningun puerto de
 * correo.
 */
export class RequestPasswordReset {
  private constructor() {}

  static async execute(
    users: UserRepository,
    challenges: IdentityChallengeRepository,
    tokens: TokenGenerator,
    clock: Clock,
    input: RequestPasswordResetInput,
    audit?: AuditWriter,
  ): Promise<PasswordResetRequestResult> {
    const email = new Email(input.email);

    const user = await users.findByEmail(email);

    if (user === null || !user.isActive) {
      // Token de relleno: se descarta, para que este camino cueste lo mismo que el otro.
      await tokens.issue();

      return { token: null };
    }

    const issued = await tokens.issue();
    const now = clock.now();
    const challenge = new IdentityChallenge({
      tokenHash: issued.tokenHash,
      purpose: "reset_password",
      expiresAt: new Date(now.getTime() + RESET_PASSWORD_TTL_MS),
    });

    await challenges.deleteByUserAndPurpose(user.id, "reset_password");
    await challenges.insert({ userId: user.id, challenge });

    await audit?.record(
      AuditEntry.accepted({
        action: "password.reset_requested",
        resourceType: "user",
        resourceId: user.id.value,
        occurredAt: now.getTime(),
        actorUserId: user.id.value,
        correlationId: input.correlationId,
      }),
    );

    return { token: issued.token };
  }
}
