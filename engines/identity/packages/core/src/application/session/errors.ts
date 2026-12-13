import { ApplicationError } from "../shared/index.js";

/**
 * Raiz de los errores de la validacion de una sesion.
 *
 * Tres desenlaces con nombre en vez de un `false`: quien llama tiene que poder distinguir un token
 * que no existe de uno que vencio y de uno que se revoco, porque la respuesta al portador es
 * distinta en cada caso. Se llaman `...Error` y no `...SessionError` para no confundirse con
 * `SessionError`, que es del agregado.
 *
 * Ningun mensaje repite el token ni su hash (AGENTS.md): un secreto bearer no se escribe donde
 * puede terminar en un log (D37). El instante si aparece, porque no es un secreto y sirve para
 * entender que paso.
 */
export class SessionValidationError extends ApplicationError {
  /** Ausente: el request no traia token. Distinto de uno que vino mal (L13). */
  static missingToken(): SessionValidationError {
    return new SessionValidationError(
      "the request carried no session token",
      "MissingSessionTokenError",
    );
  }

  /** Presente pero invalido, `null` incluido: texto vacio o algo que no es texto (L13). */
  static invalidToken(): SessionValidationError {
    return new SessionValidationError(
      "a session token must be a string of text with at least one non-space character",
      "InvalidSessionTokenError",
    );
  }

  /** El token tiene forma valida pero su hash no corresponde a ninguna sesion guardada. */
  static unknownToken(): SessionValidationError {
    return new SessionValidationError(
      "the session token does not match any session",
      "UnknownSessionError",
    );
  }

  static revoked(revokedAt: Date): SessionValidationError {
    return new SessionValidationError(
      `the session was revoked at ${revokedAt.toISOString()}`,
      "RevokedSessionError",
    );
  }

  static expired(now: Date): SessionValidationError {
    return new SessionValidationError(
      `the session is no longer valid at ${now.toISOString()}`,
      "ExpiredSessionError",
    );
  }
}
