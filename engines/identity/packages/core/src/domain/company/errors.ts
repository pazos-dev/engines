import { DomainError } from "../shared/errors/domain-error.js";
import type { CompanyStatus } from "./dto.js";
import { MAX_COMPANY_NAME_LENGTH } from "./rules.js";

/**
 * Raiz de los errores de la compania.
 *
 * El nombre se valida aca y no en el borde: es la columna que identifica a la compania en toda la
 * aplicacion, y un nombre vacio deja la pantalla de seleccion sin nada que mostrar.
 */
export class CompanyError extends DomainError {
  static invalidName(message = "company name must be a non-empty text"): CompanyError {
    return new CompanyError(message, "InvalidCompanyNameError");
  }

  static nameTooLong(maxLength = MAX_COMPANY_NAME_LENGTH): CompanyError {
    return new CompanyError(
      `company name cannot be longer than ${maxLength} characters`,
      "CompanyNameTooLongError",
    );
  }

  static cannotTransition(from: CompanyStatus, to: CompanyStatus): CompanyError {
    return new CompanyError(`a ${from} company cannot become ${to}`, "CompanyTransitionError");
  }

  static unknownStatus(value: unknown): CompanyError {
    return new CompanyError(`unknown company status ${String(value)}`, "UnknownCompanyStatusError");
  }
}
