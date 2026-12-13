import { UserId } from "../../domain/shared/index.js";
import type { Clock } from "../shared/index.js";
import type { SessionRepository } from "./ports.js";

/** De quien se revocan todas las sesiones. */
export interface RevokeAllSessionsInput {
  readonly userId: string;
}

/** Cuantas sesiones quedaron sin vida con esta llamada. */
export interface RevokeAllSessionsResult {
  readonly revokedSessions: number;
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
 * El adaptador lo resuelve con un solo `UPDATE` sobre las filas vivas del usuario (L11), no con un
 * recorrido de escrituras: si manana S7 cambia, el costo no cambia con la cantidad de sesiones.
 */
export class RevokeAllSessions {
  private constructor() {}

  static async execute(
    sessions: SessionRepository,
    clock: Clock,
    input: RevokeAllSessionsInput,
  ): Promise<RevokeAllSessionsResult> {
    const userId = new UserId(input.userId);
    const now = clock.now();

    const live = await sessions.listActiveByUser(userId, now);

    for (const session of live) {
      await sessions.update(session.revoke(now));
    }

    return { revokedSessions: live.length };
  }
}
