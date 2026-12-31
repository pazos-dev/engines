export type WorkOrderMigrationErrorCode =
  | "MIGRATION_CHECKSUM_MISMATCH"
  | "MIGRATION_MISSING"
  | "MIGRATION_INVALID_FILE"
  | "MIGRATION_MISSING_UP"
  | "MIGRATION_MISSING_DOWN";

/** Errores del runner de migraciones versionadas del schema workorder. */
export class WorkOrderMigrationError extends Error {
  readonly code: WorkOrderMigrationErrorCode;

  constructor(code: WorkOrderMigrationErrorCode, message: string) {
    super(message);
    this.name = "WorkOrderMigrationError";
    this.code = code;
  }
}

/** Errores propios del adaptador PostgreSQL de WorkOrder. */
export class WorkOrderPostgresError extends Error {
  private constructor(message: string, name: string) {
    super(message);
    this.name = name;
  }

  static scopeRequired(): WorkOrderPostgresError {
    return new WorkOrderPostgresError(
      "this operation needs a transaction with a company scope",
      "CompanyScopeRequiredError",
    );
  }

  static scopeMismatch(): WorkOrderPostgresError {
    return new WorkOrderPostgresError(
      "a nested transaction cannot change the company scope",
      "CompanyScopeMismatchError",
    );
  }

  /** Puertos que llegan en una task posterior: fallan en vez de perder datos en silencio. */
  static notPersisted(port: string): WorkOrderPostgresError {
    return new WorkOrderPostgresError(
      `the PostgreSQL adapter does not persist ${port} yet (T9.8)`,
      "PersistenceNotAvailableError",
    );
  }

  static invalidStoredValue(field: string, detail: string): WorkOrderPostgresError {
    return new WorkOrderPostgresError(
      `invalid ${field} value: ${detail}`,
      "InvalidStoredValueError",
    );
  }
}
