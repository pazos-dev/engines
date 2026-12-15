import { UserId } from "../../domain/shared/index.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { UserUnitOfWork } from "../identity/ports.js";
import type { AuditWriter, Clock, IdentityEvent } from "../shared/index.js";
import type { SessionRepository } from "./ports.js";

/** De quien se revocan todas las sesiones. */
export interface RevokeAllSessionsInput {
  readonly userId: string;
  readonly correlationId?: string | undefined;
}

/** Cuantas sesiones quedaron sin vida con esta llamada. */
export interface RevokeAllSessionsResult {
  readonly revokedSessions: number;
  /** Un `SessionRevoked` por cada escritura que se aplico, sin token ni hash. */
  readonly events: readonly IdentityEvent[];
}

/**
 * Revocar todas las sesiones de un usuario (D33).
 *
 * Es la mitad de D33 que se reusa: el cambio de contrasena y, en T9, el reset y la baja de usuario
 * llaman a este caso de uso en vez de repetir el recorrido. Devuelve cuantas revoco porque el hecho
 * que importa para la auditoria de T13 es ese numero, y porque cero es una respuesta legitima —un
 * usuario sin sesiones— y no un error.
 *
 * Se revocan las **vivas**: una sesion ya revocada ya esta cerrada y una vencida ya no sirve, asi
 * que no hay nada que anotar sobre ellas. En la practica S7 hace que sea una o ninguna, pero la
 * revocacion masiva no puede apoyarse en eso: si por lo que sea hay varias, tienen que caer todas.
 *
 * El recorrido es sobre la lista viva que se acaba de leer, y cada escritura es la estrecha del
 * puerto (S3): id e instante, `revoked_at` y nada mas. No se manda ninguna copia de la fila, asi que
 * una revocacion masiva no puede devolver a la vida ni cambiarle la compania a una sesion. El
 * adaptador decide fila por fila con la misma guarda de vida, que es lo que hace que una sesion
 * revocada en el medio del recorrido no se vuelva a escribir.
 *
 * La cuenta son las escrituras que se aplicaron, no las que se intentaron: si un request cerro una
 * de esas sesiones entre la lectura y la escritura, el numero que se devuelve —y que T13 anota en la
 * auditoria— no puede incluir una revocacion que hizo otro.
 */
export class RevokeAllSessions {
  private constructor() {}

  static async execute(
    sessions: SessionRepository,
    clock: Clock,
    input: RevokeAllSessionsInput,
    audit: AuditWriter | undefined,
    unitOfWork: UserUnitOfWork,
  ): Promise<RevokeAllSessionsResult> {
    const userId = new UserId(input.userId);

    return unitOfWork.runLocked(userId, () =>
      runRevokeAllSessions(sessions, clock, input, audit, userId),
    );
  }
}

/** Trabajo de revocacion masiva para llamadores que ya tienen el lock del usuario tomado. */
export async function runRevokeAllSessions(
  sessions: SessionRepository,
  clock: Clock,
  input: RevokeAllSessionsInput,
  audit: AuditWriter | undefined,
  userId = new UserId(input.userId),
): Promise<RevokeAllSessionsResult> {
  const now = clock.now();
  const live = await sessions.listRevocableByUser(userId, now);
  const events: IdentityEvent[] = [];

  for (const session of live) {
    if (await sessions.revoke(session.id, now)) {
      events.push(
        IdentityEvents.sessionRevoked({
          sessionId: session.id.value,
          userId: session.userId.value,
          companyId: session.companyId.value,
          occurredAt: now.getTime(),
        }),
      );
      await audit?.record(
        AuditEntry.accepted({
          action: "session.revoked",
          resourceType: "session",
          resourceId: session.id.value,
          occurredAt: now.getTime(),
          actorUserId: userId.value,
          companyId: session.companyId.value,
          correlationId: input.correlationId,
        }),
      );
    }
  }

  return { revokedSessions: events.length, events: IdentityEvents.of(...events) };
}
