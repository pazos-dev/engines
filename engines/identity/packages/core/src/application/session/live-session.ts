import type { Session } from "../../domain/session/index.js";
import type { User } from "../../domain/user/index.js";
import type { UserRepository } from "../identity/index.js";
import type { Clock, TokenGenerator } from "../shared/index.js";
import { SessionValidationError } from "./errors.js";
import type { SessionRepository } from "./ports.js";

/**
 * La sesion que se puede servir y el instante con el que se decidio.
 *
 * El instante viaja con la sesion porque rotar tiene que abrir la ventana nueva desde el mismo
 * `now` con el que se decidio que la vieja servia: dos lecturas del reloj son dos instantes y el
 * segundo podria estar pasado el tope.
 */
export interface LiveSession {
  readonly session: Session;
  readonly now: Date;
}

/**
 * El token que llega en un request, resuelto a una sesion que sirve.
 *
 * Es la parte que comparten validar, rotar y cerrar una sesion, y por eso vive una sola vez: el
 * orden de los desenlaces es deliberado —revocada gana sobre vencida, porque una sesion revocada no
 * esta vencida, esta revocada— y tres copias de ese orden son tres oportunidades de escribirlo mal.
 *
 * El caso de uso no compara secretos: hashea el token con el puerto, busca por ese hash y le
 * pregunta al agregado si sigue sirviendo. La comparacion en tiempo constante vive en el hasher y
 * en el adaptador; aca no hay ningun `===` sobre un secreto (AGENTS.md).
 *
 * El tiempo lo aporta `Clock` y nunca el reloj del sistema ni una fecha del llamador: si el
 * llamador pudiera elegir el instante, cualquiera validaria una sesion vencida pasando uno
 * conveniente.
 *
 * **No** mira el estado del usuario. Cerrar sesion tiene que funcionar para alguien suspendido —es
 * lo que queremos que pase— y quien necesita el chequeo lo pide aparte con `requireActiveUser`.
 */
export async function requireLiveSession(
  sessions: SessionRepository,
  tokens: TokenGenerator,
  clock: Clock,
  token: string | undefined,
): Promise<LiveSession> {
  const tokenHash = await tokens.hash(plainToken(token));
  const session = await sessions.findByTokenHash(tokenHash);

  if (session === null) {
    throw SessionValidationError.unknownToken();
  }

  const revokedAt = session.revokedAt;
  if (revokedAt !== undefined) {
    throw SessionValidationError.revoked(revokedAt);
  }

  const now = clock.now();
  if (!session.isActiveAt(now)) {
    throw SessionValidationError.expired(now);
  }

  return { session, now };
}

/**
 * El usuario de la sesion, exigido activo.
 *
 * Una sesion viva de alguien suspendido o dado de baja es un agujero de seguridad: el estado del
 * usuario manda sobre el token, y sin este chequeo suspender a alguien no lo sacaria del sistema
 * hasta que venciera su sesion. Un usuario que ya no esta tampoco esta activo: la sesion no sirve.
 */
export async function requireActiveUser(users: UserRepository, session: Session): Promise<User> {
  const user = await users.findById(session.userId);

  if (user === null || !user.isActive) {
    throw SessionValidationError.inactiveUser();
  }

  return user;
}

/**
 * El token que se va a hashear, sin tocarlo.
 *
 * Ausente y presente-pero-invalido son dos errores distintos (L13), y ninguno se convierte en una
 * busqueda: un token vacio normalizado a nada buscaria la sesion equivocada. Un token no se recorta
 * —el formato lo decide el generador— ni se compara con nada aca.
 */
function plainToken(value: string | undefined): string {
  if (value === undefined) {
    throw SessionValidationError.missingToken();
  }

  if (typeof value !== "string" || value.trim() === "") {
    throw SessionValidationError.invalidToken();
  }

  return value;
}
