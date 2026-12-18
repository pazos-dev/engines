/** Raiz de todos los errores de dominio del motor de terceros. */
export class DomainError extends Error {
  constructor(message: string, name: string = new.target.name) {
    super(message);
    this.name = name;
  }
}

/** Errores del tercero: un constructor nombrado por regla rota. */
export class PartyError extends DomainError {
  static invalidId(message = "party id must be a non-empty string"): PartyError {
    return new PartyError(message, "InvalidPartyIdError");
  }

  static invalidParty(message: string): PartyError {
    return new PartyError(message, "InvalidPartyError");
  }

  static invalidFiscalId(message: string): PartyError {
    return new PartyError(message, "InvalidFiscalIdError");
  }

  static invalidAddress(message: string): PartyError {
    return new PartyError(message, "InvalidAddressError");
  }

  static invalidRoles(message: string): PartyError {
    return new PartyError(message, "InvalidPartyRolesError");
  }
}
