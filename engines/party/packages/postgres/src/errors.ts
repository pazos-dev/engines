/** Raiz de los errores propios del adaptador Postgres del motor de terceros. */
export class PartyPostgresError extends Error {
  constructor(message: string, name: string = new.target.name) {
    super(message);
    this.name = name;
  }

  static invalidScope(message: string): PartyPostgresError {
    return new PartyPostgresError(message, "InvalidCompanyScopeError");
  }

  static migration(message: string): PartyPostgresError {
    return new PartyPostgresError(message, "PartyMigrationError");
  }

  static invalidRow(message: string): PartyPostgresError {
    return new PartyPostgresError(message, "InvalidPartyRowError");
  }
}
