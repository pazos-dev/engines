export type TreasuryMigrationErrorCode =
  | "MIGRATION_CHECKSUM_MISMATCH"
  | "MIGRATION_MISSING"
  | "MIGRATION_INVALID_FILE"
  | "MIGRATION_MISSING_UP"
  | "MIGRATION_MISSING_DOWN";

/** Errores del runner de migraciones versionadas del schema treasury. */
export class TreasuryMigrationError extends Error {
  readonly code: TreasuryMigrationErrorCode;

  constructor(code: TreasuryMigrationErrorCode, message: string) {
    super(message);
    this.name = "TreasuryMigrationError";
    this.code = code;
  }
}

/** Raiz de los errores propios del adaptador PostgreSQL de Treasury. */
export class TreasuryPostgresError extends Error {
  constructor(message: string, name: string = new.target.name) {
    super(message);
    this.name = name;
  }

  static transactionClosed(): TreasuryPostgresError {
    return new TreasuryPostgresError("transaction is already closed", "TransactionClosedError");
  }

  static transactionModeConflict(open: string, requested: string): TreasuryPostgresError {
    return new TreasuryPostgresError(
      `cannot join a ${open} transaction as ${requested}`,
      "TransactionModeConflictError",
    );
  }

  static invalidRow(message: string): TreasuryPostgresError {
    return new TreasuryPostgresError(message, "InvalidTreasuryRowError");
  }

  static invalidStoredValue(field: string, detail: string): TreasuryPostgresError {
    return new TreasuryPostgresError(
      `invalid ${field} value: ${detail}`,
      "InvalidStoredValueError",
    );
  }

  static storedValueOutOfRange(field: string, value: bigint): TreasuryPostgresError {
    return new TreasuryPostgresError(
      `${field} value ${value.toString()} is outside the PostgreSQL BIGINT range`,
      "StoredValueOutOfRangeError",
    );
  }
}
