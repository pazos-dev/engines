import type { SessionView } from "../../domain/session/index.js";
import type { Clock, TokenGenerator } from "../shared/index.js";
import type { UserRepository } from "../identity/index.js";
import { requireActiveUser, requireLiveSession } from "./live-session.js";
import { SessionValidationError } from "./errors.js";
import type { SessionRepository } from "./ports.js";

/** Lo que trae el request para renovar la sesion: el token crudo vigente. */
export interface RefreshInput {
  readonly token: string;
}

/**
 * La sesion rotada y el token nuevo que reemplaza al anterior.
 *
 * El crudo sale una sola vez, igual que en el login: el host lo manda al portador y la sesion
 * guardada solo tiene su hash (D39).
 */
export interface RefreshResult {
  readonly session: SessionView;
  readonly token: string;
}

/**
 * Rotar el token de una sesion viva (S1, S7, D13, D39).
 *
 * Rotar es cambiar el secreto, no volver a entrar: la sesion conserva su id, su usuario, su
 * compania y su tope absoluto, y lo que se corre hacia adelante es la ventana de 12 horas. El tope
 * de 7 dias no se mueve nunca, y `Session.rotate` recorta la ventana nueva contra el en vez de
 * pasarlo (T7): pasada la cadena, hay que entrar de nuevo.
 *
 * Se rechaza lo mismo que se rechaza al validar —desconocida, revocada, vencida— y ademas un usuario
 * que dejo de estar activo. Sin ese ultimo chequeo, suspender a alguien no serviria de nada: le
 * alcanzaria con rotar el token que tenia para seguir adentro indefinidamente.
 *
 * El token nuevo se emite antes de escribir y se guarda una sola vez: si la escritura falla, el
 * token nuevo no existe en ningun lado y el viejo sigue sirviendo, que es el unico desenlace seguro.
 */
export class Refresh {
  private constructor() {}

  static async execute(
    sessions: SessionRepository,
    users: UserRepository,
    tokens: TokenGenerator,
    clock: Clock,
    input: RefreshInput,
  ): Promise<RefreshResult> {
    const { session, now } = await requireLiveSession(sessions, tokens, clock, input.token);
    await requireActiveUser(users, session);

    const issued = await tokens.issue();
    const rotated = session.rotate(issued.tokenHash, now);

    // El token esperado viaja con la escritura (S3): si otro request roto primero, esta escritura no
    // se aplica y el token que acabamos de emitir no existe en ningun lado. Contestarlo seria
    // entregar un secreto que el servidor no reconoce.
    const stored = await sessions.rotate(session.tokenHash, rotated);

    if (!stored) {
      throw SessionValidationError.staleSession();
    }

    return { session: rotated.toView(), token: issued.token };
  }
}
