/** Raiz de los errores de aplicacion del motor de terceros. */
export class ApplicationError extends Error {
  constructor(message: string, name: string = new.target.name) {
    super(message);
    this.name = name;
  }
}

/** Errores nombrados de comandos y consultas del motor de terceros. */
export class PartyApplicationError extends ApplicationError {
  static notFound(partyId: string): PartyApplicationError {
    return new PartyApplicationError(`party ${partyId} was not found`, "PartyNotFoundError");
  }

  static alreadyExists(partyId: string): PartyApplicationError {
    return new PartyApplicationError(`party ${partyId} already exists`, "PartyAlreadyExistsError");
  }

  static staleRevision(partyId: string, expectedRevision: number): PartyApplicationError {
    return new PartyApplicationError(
      `party ${partyId} changed: expected revision ${expectedRevision}`,
      "PartyStaleError",
    );
  }

  static taxIdTaken(): PartyApplicationError {
    return new PartyApplicationError(
      "a party with the same fiscal identification already exists in this company",
      "PartyTaxIdTakenError",
    );
  }

  static invalidCursor(message = "party cursor is invalid"): PartyApplicationError {
    return new PartyApplicationError(message, "InvalidPartyCursorError");
  }

  static invalidQuery(message: string): PartyApplicationError {
    return new PartyApplicationError(message, "InvalidPartyQueryError");
  }

  static invalidRevision(message: string): PartyApplicationError {
    return new PartyApplicationError(message, "InvalidPartyRevisionError");
  }
}
