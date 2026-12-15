/**
 * Un `UPDATE ... WHERE id = $1` que no toco ninguna fila.
 *
 * Los puertos de `update` reemplazan una fila **ya guardada**: un id que no esta no se crea, porque
 * cambiar el estado de algo que no existe es un hecho que nunca ocurrio. El adaptador no lo convierte
 * en un no-op silencioso ni en un `insert`: falla y nombra la fila que se esperaba encontrar.
 */
export class RecordVanishedError extends Error {
  readonly code = "RECORD_VANISHED";
  readonly entity: string;
  readonly identity: string;

  constructor(entity: string, identity: string) {
    super(
      `the ${entity} row ${identity} is not there: an update by id does not create rows, so it was ` +
        "removed after it was read",
    );
    this.name = "RecordVanishedError";
    this.entity = entity;
    this.identity = identity;
  }
}

/**
 * `markConsumed` con un registro que no trae su `consumedAt`.
 *
 * El puerto pide el registro **ya consumido**: el consumo lo decide el agregado, y el adaptador solo lo
 * escribe. Completar la fecha con la hora de la base seria inventar el hecho y ademas un segundo reloj.
 */
export class ConsumptionNotDecidedError extends Error {
  readonly code = "CONSUMPTION_NOT_DECIDED";
  readonly tokenHash: string;

  constructor(tokenHash: string) {
    super(
      `the challenge ${tokenHash} has no consumedAt: marking it consumed is a fact the aggregate has to ` +
        "decide first, and the adapter does not read a clock",
    );
    this.name = "ConsumptionNotDecidedError";
    this.tokenHash = tokenHash;
  }
}

/**
 * `runLocked` sobre una compania que no tiene fila (D16, D24).
 *
 * `SELECT ... FOR NO KEY UPDATE` sobre nada no bloquea nada, y correr el trabajo igual seria peor que
 * fallar:
 * el llamador creeria que serializo el cupo o el ownership cuando no lo hizo. La ausencia de la fila se
 * reporta antes de la primera lectura del trabajo, no despues de escribir.
 */
export class CompanyNotLockableError extends Error {
  readonly code = "COMPANY_NOT_LOCKABLE";
  readonly companyId: string;

  constructor(companyId: string) {
    super(
      `the company ${companyId} is not there, so SELECT id FROM company WHERE id = $1 FOR NO KEY UPDATE ` +
        "locked nothing: running the work without the lock would drop the serialization D16/D24 exist " +
        "for",
    );
    this.name = "CompanyNotLockableError";
    this.companyId = companyId;
  }
}

/**
 * `runLocked` sobre un usuario que no tiene fila (S7, L33).
 *
 * Mismo razonamiento que `CompanyNotLockableError`: un `SELECT ... FOR NO KEY UPDATE` que no encontro
 * nada no
 * bloqueo nada, y correr el login igual dejaria la carrera de vuelta sin que nadie se entere. La ausencia
 * se reporta antes de la primera lectura del trabajo.
 */
export class UserNotLockableError extends Error {
  readonly code = "USER_NOT_LOCKABLE";
  readonly userId: string;

  constructor(userId: string) {
    super(
      `the user ${userId} is not there, so SELECT id FROM "user" WHERE id = $1 FOR NO KEY UPDATE locked ` +
        "nothing: running the login without it would bring back the 23505 the lock exists to avoid (S7)",
    );
    this.name = "UserNotLockableError";
    this.userId = userId;
  }
}

/** Una opcion de `PgDatabase` no tiene el rango que el adaptador puede aplicar sin inventar. */
export class DatabaseConfigurationError extends Error {
  readonly code = "DATABASE_CONFIGURATION";

  constructor(message: string) {
    super(message);
    this.name = "DatabaseConfigurationError";
  }
}

/**
 * Un fallo transitorio de PostgreSQL que conviene reintentar, pero solo si quien llama lo pide y la
 * operacion es idempotente (S13/A13).
 *
 * Los dos SQLSTATE clasificados son `40001` (serialization_failure) y `40P01` (deadlock_detected):
 * la transaccion ya fue deshecha por el servidor, asi que reintentar no deja escrituras a medias. El
 * resto de los errores no se envuelve ni se reintenta: un `23505` o un timeout de sentencia no se
 * arreglan repitiendo la sentencia.
 */
export class TransientDatabaseError extends Error {
  readonly code = "TRANSIENT_DATABASE_ERROR";
  readonly sqlState: "40001" | "40P01";

  constructor(sqlState: "40001" | "40P01", detail: string, cause: unknown) {
    super(`the database failed with transient SQLSTATE ${sqlState}: ${detail}`, { cause });
    this.name = "TransientDatabaseError";
    this.sqlState = sqlState;
  }
}

/** `statement_timeout` configurado por `PgDatabase`; SQLSTATE 57014 con mensaje de timeout. */
export class StatementTimeoutError extends Error {
  readonly code = "STATEMENT_TIMEOUT";
  readonly sqlState = "57014";

  constructor(detail: string, cause: unknown) {
    super(`the database statement timed out: ${detail}`, { cause });
    this.name = "StatementTimeoutError";
  }
}

/** `lock_timeout` configurado por `PgDatabase`; SQLSTATE 55P03 con mensaje de lock timeout. */
export class LockTimeoutError extends Error {
  readonly code = "LOCK_TIMEOUT";
  readonly sqlState = "55P03";

  constructor(detail: string, cause: unknown) {
    super(`the database lock timed out: ${detail}`, { cause });
    this.name = "LockTimeoutError";
  }
}

function errorCodeOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }

  const code = (error as { readonly code?: unknown }).code;

  return typeof code === "string" ? code : null;
}

function errorMessageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { readonly message?: unknown }).message;

    return typeof message === "string" ? message : String(message);
  }

  return String(error);
}

/**
 * Clasifica los fallos de PostgreSQL que el adaptador necesita nombrar (S13/A13).
 *
 * Los errores que no son transitorios ni timeouts se devuelven tal cual: las pruebas y los casos de
 * uso miran sus SQLSTATE (`23505`, `23503`, `23514`) y envolverlos cambiaria el contrato del motor.
 */
export function classifyDatabaseError(error: unknown): unknown {
  if (
    error instanceof TransientDatabaseError ||
    error instanceof StatementTimeoutError ||
    error instanceof LockTimeoutError
  ) {
    return error;
  }

  const code = errorCodeOf(error);
  const detail = errorMessageOf(error);

  if (code === "40001" || code === "40P01") {
    return new TransientDatabaseError(code, detail, error);
  }

  if (code === "57014" && /statement timeout/i.test(detail)) {
    return new StatementTimeoutError(detail, error);
  }

  if (code === "55P03" && /lock timeout/i.test(detail)) {
    return new LockTimeoutError(detail, error);
  }

  return error;
}
