import { DomainError } from "./domain-error.js";

/**
 * Raiz de los errores del identificador de compania.
 *
 * Los otros motores reciben este identificador y no lo interpretan: por eso el motor de identidad
 * no le impone formato, solo exige que sea un texto con contenido.
 */
export class CompanyIdError extends DomainError {
  static invalid(message = "company id must be a non-empty string"): CompanyIdError {
    return new CompanyIdError(message, "InvalidCompanyIdError");
  }
}
