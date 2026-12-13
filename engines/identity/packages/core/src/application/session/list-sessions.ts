import type { Session } from "../../domain/session/index.js";
import { UserId } from "../../domain/shared/index.js";
import type { Clock } from "../shared/index.js";
import type { SessionRepository } from "./ports.js";

/** De quien se listan las sesiones. */
export interface ListSessionsInput {
  readonly userId: string;
}

/** Las sesiones vivas del usuario, de la mas nueva a la mas vieja. */
export interface ListSessionsResult {
  readonly sessions: readonly Session[];
}

/**
 * Listar las sesiones vivas de un usuario (S1).
 *
 * "Vivas" es la pregunta del agregado en `now`, no "todas las filas": una sesion revocada o vencida
 * no es una sesion abierta y mostrarla seria ofrecerle al usuario cerrar algo que ya esta cerrado.
 *
 * El orden —la mas nueva primero— se decide aca y no en el adaptador, porque es parte de lo que el
 * caso de uso promete y no de como este guardado. Ordenar dos elementos no cuesta nada; un listado
 * que cambia de orden segun el motor de la base, si.
 *
 * Hoy S7 hace que haya cero o una, y por eso el orden parece no importar. Se ordena igual: el dia
 * que haya dos, el caso de uso sigue contestando lo mismo, y el invariante de la base no es algo que
 * este caso de uso pueda dar por hecho.
 */
export class ListSessions {
  private constructor() {}

  static async execute(
    sessions: SessionRepository,
    clock: Clock,
    input: ListSessionsInput,
  ): Promise<ListSessionsResult> {
    const userId = new UserId(input.userId);
    const live = await sessions.listActiveByUser(userId, clock.now());

    return {
      sessions: live.toSorted((left, right) => right.issuedAt.getTime() - left.issuedAt.getTime()),
    };
  }
}
