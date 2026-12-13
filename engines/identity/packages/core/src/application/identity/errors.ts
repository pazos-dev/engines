import type { Email } from "../../domain/shared/index.js";
import { ApplicationError } from "../shared/index.js";

/**
 * Raiz de los errores del alta de usuario.
 *
 * Una sola clase con constructores nombrados, como los errores del dominio (D8): quien atrapa
 * `ApplicationError` distingue el caso por `name` sin importar una clase por cada uno.
 *
 * Ningun mensaje lleva la contrasena, ni el hash, ni el texto plano. El correo si aparece: es el
 * dato con el que el host arma la respuesta y no es un secreto bearer.
 */
export class RegistrationError extends ApplicationError {
  static emailTaken(email: Email): RegistrationError {
    return new RegistrationError(
      `the email ${email.value} is already registered`,
      "EmailAlreadyRegisteredError",
    );
  }

  /** Ausente: no vino contrasena. Es distinto de una que vino mal (L13). */
  static missingPassword(): RegistrationError {
    return new RegistrationError("the request carried no password", "MissingPasswordError");
  }

  /** Presente pero invalida, `null` incluido: texto vacio o algo que no es texto (L13). */
  static invalidPassword(): RegistrationError {
    return new RegistrationError(
      "a password must be a string of text with at least one non-space character",
      "InvalidPlainPasswordError",
    );
  }
}
