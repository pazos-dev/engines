import { ApplicationError } from "../shared/index.js";

/**
 * Raiz de los errores del alta de usuario.
 *
 * Una sola clase con constructores nombrados, como los errores del dominio (D8): quien atrapa
 * `ApplicationError` distingue el caso por `name` sin importar una clase por cada uno.
 *
 * Queda solo para lo que **no** es un hecho del alta: una peticion que no se puede ni empezar
 * —contrasena ausente o invalida—. Un correo con dueno dejo de ser un error aca: es un resultado
 * (`alreadyRegistered`), porque un error propio con el correo adentro es el oraculo de existencia que
 * S12 saca del motor. Ningun mensaje lleva la contrasena, ni el hash, ni el texto plano, y el correo
 * tampoco aparece por el mismo motivo.
 */
export class RegistrationError extends ApplicationError {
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
