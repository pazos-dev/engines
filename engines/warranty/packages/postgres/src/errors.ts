/** Raiz de los errores propios del adaptador Postgres del motor de garantias. */
export class WarrantyPostgresError extends Error {
  constructor(message: string, name: string = new.target.name, options?: ErrorOptions) {
    super(message, options);
    this.name = name;
  }

  static invalidScope(message: string, options?: ErrorOptions): WarrantyPostgresError {
    return new WarrantyPostgresError(message, "InvalidCompanyScopeError", options);
  }

  static migration(message: string, options?: ErrorOptions): WarrantyPostgresError {
    return new WarrantyPostgresError(message, "WarrantyMigrationError", options);
  }

  static invalidRow(message: string, options?: ErrorOptions): WarrantyPostgresError {
    return new WarrantyPostgresError(message, "InvalidWarrantyRowError", options);
  }

  static readSnapshotConflict(options?: ErrorOptions): WarrantyPostgresError {
    return new WarrantyPostgresError(
      "reads requiring a repeatable read snapshot cannot run inside a write transaction; " +
        "run reads outside store.run or through withReadSnapshot",
      "ReadSnapshotConflictError",
      options,
    );
  }

  static writeInReadSnapshot(options?: ErrorOptions): WarrantyPostgresError {
    return new WarrantyPostgresError(
      "write transaction cannot start inside a read-only snapshot",
      "WriteInReadSnapshotError",
      options,
    );
  }
}
