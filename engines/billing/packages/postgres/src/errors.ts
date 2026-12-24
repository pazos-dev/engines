export type BillingMigrationErrorCode =
  | "MIGRATION_CHECKSUM_MISMATCH"
  | "MIGRATION_MISSING"
  | "MIGRATION_INVALID_FILE"
  | "MIGRATION_MISSING_UP"
  | "MIGRATION_MISSING_DOWN";

export class BillingMigrationError extends Error {
  readonly code: BillingMigrationErrorCode;

  constructor(code: BillingMigrationErrorCode, message: string) {
    super(message);
    this.name = "BillingMigrationError";
    this.code = code;
  }
}

/** Raiz de los errores propios del adaptador PostgreSQL del motor comercial. */
export class BillingPostgresError extends Error {
  constructor(message: string, name: string = new.target.name) {
    super(message);
    this.name = name;
  }

  static invalidRow(message: string): BillingPostgresError {
    return new BillingPostgresError(message, "InvalidBillingRowError");
  }

  static invalidStoredValue(field: string, detail: string): BillingPostgresError {
    return new BillingPostgresError(`invalid ${field} value: ${detail}`, "InvalidStoredValueError");
  }

  static storedValueOutOfRange(field: string, value: bigint): BillingPostgresError {
    return new BillingPostgresError(
      `${field} value ${value.toString()} is outside the PostgreSQL BIGINT range`,
      "StoredValueOutOfRangeError",
    );
  }
}
