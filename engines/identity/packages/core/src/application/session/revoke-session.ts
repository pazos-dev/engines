import type { Session } from "../../domain/session/index.js";
import { SessionId, UserId } from "../../domain/shared/index.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent } from "../shared/index.js";
import { SessionRevocationError } from "./errors.js";
import type { SessionRepository } from "./ports.js";

/**
 * Lo que manda el host para revocar una sesion concreta.
 *
 * `actorUserId` es el actor —lo resuelve el host a partir de la sesion validada— y `sessionId` el
 * identificador de la sesion a tumbar. El actor **nunca** sale de la sesion que se revoca: leerlo de
 * ahi es el IDOR clasico, donde la victima termina autorizando su propio cierre.
 */
export interface RevokeSessionInput {
  readonly actorUserId: string;
  readonly sessionId: string;
  readonly correlationId?: string | undefined;
}

/** La sesion que quedo revocada, como quedo guardada. */
export interface RevokeSessionResult {
  readonly session: Session;
  /** `SessionRevoked` para la sesion propia que se tumbo (D36). */
  readonly events: readonly IdentityEvent[];
}

/**
 * Revocar una sesion propia (S1, D33).
 *
 * La guarda contra IDOR no es una comparacion: es la forma de la lectura. Se piden **solo** las
 * sesiones vivas del actor y se busca el id adentro de esa lista, asi que la sesion de otra persona
 * no se puede ni leer, y una sesion que no se puede leer no se puede revocar. Una comparacion
 * despues de leer por id daria el mismo resultado solo si nadie se olvida de escribirla.
 *
 * Por eso mismo un id ajeno y un id inexistente responden el mismo error con el mismo mensaje: decir
 * "esa sesion es de otro" seria confirmar que existe.
 *
 * Una sesion propia pero ya revocada o vencida tampoco esta en la lista, y el mismo error lo dice.
 *
 * La escritura es la estrecha del puerto (S3): viaja el id y el instante, y lo unico que cambia en la
 * fila es `revoked_at`. La copia revocada que se contesta se arma con el agregado y no se guarda.
 *
 * Si el puerto contesta que no se aplico, el id dejo de ser una sesion viva del actor entre la
 * lectura y la escritura: es el mismo hecho que la lista no la traiga, asi que se responde el mismo
 * error. Contestar la copia seria afirmar una revocacion que hizo otro.
 */
export class RevokeSession {
  private constructor() {}

  static async execute(
    sessions: SessionRepository,
    clock: Clock,
    input: RevokeSessionInput,
    audit?: AuditWriter,
  ): Promise<RevokeSessionResult> {
    const actorUserId = new UserId(input.actorUserId);
    const sessionId = new SessionId(input.sessionId);
    const now = clock.now();

    const own = await sessions.listActiveByUser(actorUserId, now);
    const session = own.find((candidate) => candidate.id.equals(sessionId));

    if (session === undefined) {
      await audit?.record(
        AuditEntry.rejected({
          action: "session.revoked",
          resourceType: "session",
          resourceId: sessionId.value,
          occurredAt: now.getTime(),
          actorUserId: actorUserId.value,
          correlationId: input.correlationId,
        }),
      );
      throw SessionRevocationError.notRevocable();
    }

    const revoked = session.revoke(now);

    if (!(await sessions.revoke(session.id, now))) {
      throw SessionRevocationError.notRevocable();
    }

    await audit?.record(
      AuditEntry.accepted({
        action: "session.revoked",
        resourceType: "session",
        resourceId: revoked.id.value,
        occurredAt: now.getTime(),
        actorUserId: actorUserId.value,
        companyId: revoked.companyId.value,
        correlationId: input.correlationId,
      }),
    );

    return {
      session: revoked,
      events: IdentityEvents.of(
        IdentityEvents.sessionRevoked({
          sessionId: revoked.id.value,
          userId: revoked.userId.value,
          companyId: revoked.companyId.value,
          occurredAt: now.getTime(),
        }),
      ),
    };
  }
}
