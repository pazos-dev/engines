import type { SessionView } from "../../domain/session/index.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent, TokenGenerator } from "../shared/index.js";
import { requireLiveSession } from "./live-session.js";
import { SessionValidationError } from "./errors.js";
import type { UserUnitOfWork } from "../identity/ports.js";
import type { SessionRepository } from "./ports.js";

/** Lo que trae el request para cerrar la sesion: el token crudo que la identifica. */
export interface LogoutInput {
  readonly token: string;
  readonly correlationId?: string | undefined;
}

/** La sesion que quedo revocada, como quedo guardada. */
export interface LogoutResult {
  readonly session: SessionView;
  /** `SessionRevoked` para la sesion que este token identificaba (D36). */
  readonly events: readonly IdentityEvent[];
}

/**
 * Cerrar la sesion del token presentado (S1).
 *
 * Se revoca la sesion que **el token identifica**, no la que el cuerpo del request diga: el unico
 * que puede cerrar una sesion es quien tiene su secreto.
 *
 * El token se resuelve con `requireLiveSession`, asi que un token que no existe, uno ya revocado y
 * uno vencido se rechazan con el mismo vocabulario con el que se rechazan en cualquier otro
 * request. Cerrar dos veces no es un exito silencioso: la segunda vez la sesion ya no esta viva y el
 * caso de uso lo dice, porque "cerre algo que ya estaba cerrado" no es el hecho que ocurrio.
 *
 * La sesion se resuelve una sola vez, antes del lock, y adentro del lock se revoca por su id con
 * ese mismo instante. Un refresh concurrente rota el `token_hash` de la misma sesion —mismo id,
 * misma cadena— sin tomar el lock del usuario; si el cierre releyera por el hash viejo adentro del
 * lock, encontraria la fila rotada como ausente y fallaria aunque la sesion siguiera viva.
 *
 * No mira el estado del usuario a proposito: cerrar sesion tiene que funcionar incluso para una
 * cuenta suspendida, que es justo a la que queremos ver salir.
 *
 * La copia revocada es lo que se contesta, no lo que se escribe (S3): al puerto le van el id y el
 * instante, y el adaptador mueve unicamente `revoked_at`. La copia sirve para devolver la sesion
 * como quedo guardada sin volver a leerla.
 *
 * Si la escritura no se aplica, no se contesta exito: significa que otro request cerro esa sesion
 * entre la lectura y la escritura, y decir "cerre" lo que cerro otro es el mismo tipo de mentira que
 * el caso de uso ya rechaza cuando el token llega revocado.
 */
export class Logout {
  private constructor() {}

  static async execute(
    sessions: SessionRepository,
    tokens: TokenGenerator,
    clock: Clock,
    input: LogoutInput,
    audit: AuditWriter | undefined,
    unitOfWork: UserUnitOfWork,
  ): Promise<LogoutResult> {
    const { session, now } = await requireLiveSession(sessions, tokens, clock, input.token);

    return unitOfWork.runLocked(session.userId, async () => {
      const revoked = session.revoke(now);

      if (!(await sessions.revoke(session.id, now))) {
        throw SessionValidationError.staleSession();
      }

      await audit?.record(
        AuditEntry.accepted({
          action: "session.revoked",
          resourceType: "session",
          resourceId: revoked.id.value,
          occurredAt: now.getTime(),
          actorUserId: revoked.userId.value,
          companyId: revoked.companyId.value,
          correlationId: input.correlationId,
        }),
      );

      return {
        session: revoked.toView(),
        events: IdentityEvents.of(
          IdentityEvents.sessionRevoked({
            sessionId: revoked.id.value,
            userId: revoked.userId.value,
            companyId: revoked.companyId.value,
            occurredAt: now.getTime(),
          }),
        ),
      };
    });
  }
}
