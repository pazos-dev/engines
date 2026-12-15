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

  /**
   * La sesion cambio entre la lectura y la escritura: otro request la revoco o la roto primero (S3).
   *
   * Es el desenlace honesto de una carrera. El puerto contesta que la escritura no se aplico —no
   * por que—, asi que lo unico que se sabe es que la sesion que se leyo ya no es la fila que se iba a
   * escribir. Contestar exito seria peor: en un refresh seria entregar un token que no quedo
   * guardado, y en un logout seria decir que se cerro algo que cerro otro.
   */
  static staleSession(): SessionValidationError {
    return new SessionValidationError(
      "the session is no longer the one this request read, so the write was not applied",
      "StaleSessionError",
    );
  }

  /**
   * El usuario dueno de la sesion no esta activo: suspendido, dado de baja, o ya no hay fila.
   *
   * Una sesion viva de alguien suspendido es un agujero, no una comodidad: el estado del usuario
   * manda sobre el token. Un usuario ausente cae aca tambien, porque "no esta" es la forma mas
   * fuerte de "no esta activo" y separarlos solo agregaria un nombre para el mismo desenlace.
   */
  static inactiveUser(): SessionValidationError {
    return new SessionValidationError(
      "the session belongs to a user that is not active",
      "InactiveUserError",
    );
  }
}

/**
 * Raiz de los errores de revocar una sesion concreta.
 *
 * Un solo desenlace, y a proposito: el caso de uso lee unicamente las sesiones vivas del actor, asi
 * que un id de otra persona y un id que no existe se ven igual desde adentro. Distinguirlos —"no es
 * tuya" contra "no existe"— le diria a quien prueba identificadores que sesiones hay.
 */
export class SessionRevocationError extends ApplicationError {
  static notRevocable(): SessionRevocationError {
    return new SessionRevocationError(
      "the session is not one of the acting user's live sessions",
      "SessionNotRevocableError",
    );
  }
}

/**
 * Raiz de los errores de validar el contexto de compania de una sesion (A4, S2, S3).
 *
 * `ValidateSession` valida la sesion y el usuario; este contexto agrega la compania activa, la
 * membresia activa y los permisos efectivos. Cada desenlace tiene nombre propio: la sesion ya
 * identifica al usuario, asi que distinguir por que compania no sirve es util para el host.
 */
export class CompanyContextError extends ApplicationError {
  /** El request pidio una compania distinta de la compania activa de la sesion. */
  static companyMismatch(): CompanyContextError {
    return new CompanyContextError(
      "the requested company is not the active company of the session",
      "SessionCompanyMismatchError",
    );
  }

  /** La compania no existe o no esta activa: suspendida, archivada o ausente. */
  static companyNotActive(status: string): CompanyContextError {
    return new CompanyContextError(`the company is not active: ${status}`, "InactiveCompanyError");
  }

  /** El usuario no tiene membresia activa en la compania: ausente, suspendida o dada de baja. */
  static membershipNotActive(): CompanyContextError {
    return new CompanyContextError(
      "the user has no active membership in the company",
      "InactiveMembershipError",
    );
  }
}

/**
 * Raiz de los errores de la politica de sesiones vivas concurrentes (S22, A16).
 *
 * El login rechaza cuando el tope de sesiones vivas se alcanzo y la politica del host pide rechazar,
 * sin revocar ni insertar nada.
 */
export class SessionPolicyError extends ApplicationError {
  static limitReached(maxActiveSessionsPerUser: number): SessionPolicyError {
    return new SessionPolicyError(
      `the user already has ${maxActiveSessionsPerUser} live sessions`,
      "SessionLimitReachedError",
    );
  }
}

/**
 * Raiz de los errores de paginacion del listado de sesiones (S11/A13).
 *
 * El listado expuesto no acepta una pagina sin tope ni un desplazamiento imposible: el limite
 * ausente usa el valor por defecto y el invalido falla con nombre antes de tocar el almacenamiento.
 */
export class SessionListingError extends ApplicationError {
  static invalidLimit(max: number): SessionListingError {
    return new SessionListingError(
      `the session page limit must be an integer between 1 and ${max}`,
      "InvalidSessionPageLimitError",
    );
  }

  static invalidOffset(): SessionListingError {
    return new SessionListingError(
      "the session page offset must be a non-negative integer",
      "InvalidSessionPageOffsetError",
    );
  }
}
