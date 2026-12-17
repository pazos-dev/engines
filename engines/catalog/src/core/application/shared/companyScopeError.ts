import ApplicationError from "./applicationError.js";

/** La operación requiere una compañía y la sesión no tiene alcance de empresa. */
export class CompanyScopeError extends ApplicationError {
  readonly code = "COMPANY_SCOPE_REQUIRED";

  constructor(
    message = "La operación necesita una compañía y la sesión no tiene alcance de empresa",
  ) {
    super(message);
  }
}

/** La sesión ya está acotada a una compañía y no se puede reacotar a otra. */
export class CompanyScopeConflictError extends ApplicationError {
  readonly code = "COMPANY_SCOPE_CONFLICT";

  constructor(
    readonly currentCompany: string,
    readonly requestedCompany: string,
  ) {
    super(
      `La sesión está acotada a la compañía "${currentCompany}" y no se puede reacotar a otra compañía ("${requestedCompany}")`,
    );
  }
}
