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
}
