import { DomainError } from "./domain-error.js";

/** Errores del identificador opaco de una politica de garantia. */
export class PolicyIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "policy id must be a non-empty string"): PolicyIdError {
    return new PolicyIdError(message, "InvalidPolicyIdError");
  }
}

/** Errores del identificador opaco de una asignacion de politica. */
export class AssignmentIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "assignment id must be a non-empty string"): AssignmentIdError {
    return new AssignmentIdError(message, "InvalidAssignmentIdError");
  }
}

/** Errores del identificador opaco de una garantia otorgada o recibida. */
export class GrantIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "grant id must be a non-empty string"): GrantIdError {
    return new GrantIdError(message, "InvalidGrantIdError");
  }
}

/** Errores del identificador opaco de un reclamo de garantia. */
export class ClaimIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "claim id must be a non-empty string"): ClaimIdError {
    return new ClaimIdError(message, "InvalidClaimIdError");
  }
}

/** Errores del identificador opaco de un producto, variante o servicio vendible. */
export class SellableIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "sellable id must be a non-empty string"): SellableIdError {
    return new SellableIdError(message, "InvalidSellableIdError");
  }
}

/** Errores del identificador opaco de un tercero de Party. */
export class CounterpartyIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "counterparty id must be a non-empty string"): CounterpartyIdError {
    return new CounterpartyIdError(message, "InvalidCounterpartyIdError");
  }
}

/** Errores del identificador opaco de una unidad fisica. */
export class UnitIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "unit id must be a non-empty string"): UnitIdError {
    return new UnitIdError(message, "InvalidUnitIdError");
  }
}
