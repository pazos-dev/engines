import type { SessionView } from "../../domain/session/index.js";
import { UserId } from "../../domain/shared/index.js";
import type { Clock } from "../shared/index.js";
import { resolveSessionPage } from "./listing.js";
import type { SessionRepository } from "./ports.js";

/** De quien se listan las sesiones y que pagina se pide (S11/A13). */
export interface ListSessionsInput {
  readonly userId: string;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

/** Las sesiones vivas del usuario, de la mas nueva a la mas vieja, como vistas redactadas. */
export interface ListSessionsResult {
  readonly sessions: readonly SessionView[];
}

/**
 * Listar las sesiones vivas de un usuario (S1).
 *
 * "Vivas" es la pregunta del agregado en `now`, no "todas las filas": una sesion revocada o vencida
 * no es una sesion abierta y mostrarla seria ofrecerle al usuario cerrar algo que ya esta cerrado.
 *
 * El orden —la mas nueva primero, con el id como desempate— se decide aca y en el adaptador, porque
 * es parte de lo que el caso de uso promete y de como se elige una pagina estable. El listado es
 * publico y por eso siempre pide una pagina acotada: `limit` usa `DEFAULT_SESSION_PAGE_LIMIT` y no
 * puede pasar `MAX_SESSION_PAGE_LIMIT`; `offset` no puede ser negativo. Una sesion revocada o vencida
 * no aparece, y una pagina pedida mas alla del final devuelve una lista vacia.
 */
export class ListSessions {
  private constructor() {}

  static async execute(
    sessions: SessionRepository,
    clock: Clock,
    input: ListSessionsInput,
  ): Promise<ListSessionsResult> {
    const userId = new UserId(input.userId);
    const page = resolveSessionPage({ limit: input.limit, offset: input.offset });
    const live = await sessions.listActiveByUser(userId, clock.now(), page);

    return {
      sessions: live
        .toSorted((left, right) => {
          const issued = right.issuedAt.getTime() - left.issuedAt.getTime();

          return issued !== 0 ? issued : right.id.value.localeCompare(left.id.value);
        })
        .map((session) => session.toView()),
    };
  }
}
