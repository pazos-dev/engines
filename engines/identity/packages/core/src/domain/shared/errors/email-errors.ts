import { DomainError } from "./domain-error.js";

/**
 * Raiz de los errores del email.
 *
 * Un email no es un detalle de presentacion: es la clave con la que se identifica a una persona
 * (D35 lo hace unico). Por eso el formato se rechaza al construir y no en el borde.
 */
export class EmailError extends DomainError {
  static invalid(message = "email must have the shape of an address"): EmailError {
    return new EmailError(message, "InvalidEmailError");
  }

  static tooLong(maxLength: number): EmailError {
    return new EmailError(
      `email cannot be longer than ${maxLength} characters`,
      "EmailTooLongError",
    );
  }
}
