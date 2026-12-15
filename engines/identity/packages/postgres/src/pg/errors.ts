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
 * `SELECT ... FOR UPDATE` sobre nada no bloquea nada, y correr el trabajo igual seria peor que fallar:
 * el llamador creeria que serializo el cupo o el ownership cuando no lo hizo. La ausencia de la fila se
 * reporta antes de la primera lectura del trabajo, no despues de escribir.
 */
export class CompanyNotLockableError extends Error {
  readonly code = "COMPANY_NOT_LOCKABLE";
  readonly companyId: string;

  constructor(companyId: string) {
    super(
      `the company ${companyId} is not there, so SELECT id FROM company WHERE id = $1 FOR UPDATE ` +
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
 * Mismo razonamiento que `CompanyNotLockableError`: un `SELECT ... FOR UPDATE` que no encontro nada no
 * bloqueo nada, y correr el login igual dejaria la carrera de vuelta sin que nadie se entere. La ausencia
 * se reporta antes de la primera lectura del trabajo.
 */
export class UserNotLockableError extends Error {
  readonly code = "USER_NOT_LOCKABLE";
  readonly userId: string;

  constructor(userId: string) {
    super(
      `the user ${userId} is not there, so SELECT id FROM "user" WHERE id = $1 FOR UPDATE locked ` +
        "nothing: running the login without it would bring back the 23505 the lock exists to avoid (S7)",
    );
    this.name = "UserNotLockableError";
    this.userId = userId;
  }
}
