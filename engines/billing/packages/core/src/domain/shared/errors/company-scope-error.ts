import { DomainError } from "./domain-error.js";

/** Errores del ambito autorizado de empresa y actor que entrega el host. */
export class CompanyScopeError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidCompanyId(
    message = "company scope needs a companyId that is a non-empty string",
  ): CompanyScopeError {
    return new CompanyScopeError(message, "InvalidCompanyIdError");
  }

  static invalidActorId(
    message = "company scope actorId must be a non-empty string when present",
  ): CompanyScopeError {
    return new CompanyScopeError(message, "InvalidActorIdError");
  }

  static mismatch(current: string, requested: string): CompanyScopeError {
    return new CompanyScopeError(
      `a nested transaction cannot change company from ${current} to ${requested}`,
      "CompanyScopeMismatchError",
    );
  }

  static required(): CompanyScopeError {
    return new CompanyScopeError(
      "a company scope is required inside an open transaction",
      "CompanyScopeRequiredError",
    );
  }
}
