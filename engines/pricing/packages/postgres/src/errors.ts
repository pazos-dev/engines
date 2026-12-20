/** Raiz de los errores propios del adaptador Postgres del motor de precios. */
export class PricingPostgresError extends Error {
  constructor(message: string, name: string = new.target.name) {
    super(message);
    this.name = name;
  }

  static invalidScope(message: string): PricingPostgresError {
    return new PricingPostgresError(message, "InvalidCompanyScopeError");
  }

  static migration(message: string): PricingPostgresError {
    return new PricingPostgresError(message, "PricingMigrationError");
  }

  static invalidRow(message: string): PricingPostgresError {
    return new PricingPostgresError(message, "InvalidPricingRowError");
  }
}
