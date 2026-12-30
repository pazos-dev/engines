export type ValuationMigrationErrorCode =
  | "MIGRATION_CHECKSUM_MISMATCH"
  | "MIGRATION_MISSING"
  | "MIGRATION_INVALID_FILE"
  | "MIGRATION_MISSING_UP"
  | "MIGRATION_MISSING_DOWN";

/** Errores del runner de migraciones versionadas del schema valuation. */
export class ValuationMigrationError extends Error {
  readonly code: ValuationMigrationErrorCode;

  constructor(code: ValuationMigrationErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ValuationMigrationError";
    this.code = code;
  }
}

/** Raiz de los errores propios del adaptador PostgreSQL de Valuation. */
export class ValuationPostgresError extends Error {
  constructor(message: string, name: string = new.target.name, options?: ErrorOptions) {
    super(message, options);
    this.name = name;
  }

  static invalidScope(message: string, options?: ErrorOptions): ValuationPostgresError {
    return new ValuationPostgresError(message, "InvalidValuationScopeError", options);
  }

  static transactionModeConflict(message: string): ValuationPostgresError {
    return new ValuationPostgresError(message, "ValuationTransactionModeError");
  }

  static invalidRow(message: string, options?: ErrorOptions): ValuationPostgresError {
    return new ValuationPostgresError(message, "InvalidValuationRowError", options);
  }

  static invalidStoredValue(
    field: string,
    detail: string,
    options?: ErrorOptions,
  ): ValuationPostgresError {
    return new ValuationPostgresError(
      `invalid ${field} value: ${detail}`,
      "InvalidStoredValueError",
      options,
    );
  }

  static storedValueOutOfRange(field: string, value: bigint): ValuationPostgresError {
    return new ValuationPostgresError(
      `${field} value ${value.toString()} is outside the PostgreSQL BIGINT range`,
      "StoredValueOutOfRangeError",
    );
  }
}
