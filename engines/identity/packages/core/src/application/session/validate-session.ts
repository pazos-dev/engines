import type { SessionView } from "../../domain/session/index.js";
import type { Clock, TokenGenerator } from "../shared/index.js";
import type { UserRepository } from "../identity/index.js";
import { requireActiveUser, requireLiveSession } from "./live-session.js";
import type { SessionRepository } from "./ports.js";

/** Lo que trae el request: el token crudo, tal como lo mando el portador. */
export interface ValidateSessionInput {
  readonly token: string;
}

/**
 * La sesion que quedo validada.
 *
 * Objeto propio y no la entidad suelta, por la misma razon que en el alta: lo que el host necesita
 * agregar despues (la compania activa, un permiso, un evento) entra sin romper la firma.
 */
export interface SessionValidationResult {
  readonly session: SessionView;
}

/**
 * Validacion de una sesion a partir del token que presenta el portador (S1, S7, D39).
 *
 * Son dos preguntas y las dos tienen que dar que si: que el token corresponda a una sesion viva —lo
 * resuelve `requireLiveSession`, con el orden de desenlaces explicado alla— y que el usuario de esa
 * sesion siga activo. Lo segundo es lo que convierte "suspender a alguien" en algo que pasa de
 * verdad y no en una etiqueta: sin ese chequeo, una persona suspendida seguiria operando hasta que
 * venciera su sesion.
 *
 * El estado del usuario se lee por `UserRepository` y no se deduce de la sesion: la sesion no
 * guarda el estado de nadie, y una copia seria una segunda verdad que se desactualiza sola.
 *
 * **No** valida membresia, compania ni permisos (A4). Eso es `ValidateCompanyContext`, que usa el
 * host en cada request que opera dentro de una compania: una sesion puede seguir viva mientras su
 * membresia se suspendio o la compania se archivo, y distinguir las dos preguntas es lo que permite
 * cerrar sesion o cambiar de compania con el vocabulario de siempre.
 */
export class ValidateSession {
  private constructor() {}

  static async execute(
    sessions: SessionRepository,
    users: UserRepository,
    tokens: TokenGenerator,
    clock: Clock,
    input: ValidateSessionInput,
  ): Promise<SessionValidationResult> {
    const { session } = await requireLiveSession(sessions, tokens, clock, input.token);
    await requireActiveUser(users, session);

    return { session: session.toView() };
  }
}
