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

/** El campo de la contrasena que fallo. `undefined` es la del login, que el host no etiqueta. */
export type PasswordField = "current" | "new";

/**
 * Raiz de los errores de los casos de uso que prueban una contrasena: entrar y cambiarla.
 *
 * Un solo error para todo lo que puede salir mal en un login —correo desconocido, credencial
 * ausente, contrasena equivocada, usuario suspendido o dado de baja—. Es deliberado: si el nombre
 * del error cambiara segun cual de los cuatro fallo, la respuesta le diria a quien prueba
 * contrasenas que la cuenta existe, o que existe y esta activa. El mensaje tampoco los distingue.
 *
 * El cambio de contrasena si dice que la contrasena actual no coincide: ahi quien llama ya tiene
 * una sesion probada, asi que no hay nada que ocultarle, y saber que el campo esta mal es lo unico
 * que le permite corregirlo.
 *
 * Ningun mensaje repite la contrasena, el hash ni el token (D37, AGENTS.md).
 */
export class AuthenticationError extends ApplicationError {
  static invalidCredentials(): AuthenticationError {
    return new AuthenticationError(
      "the email and the password do not match an active account",
      "InvalidCredentialsError",
    );
  }

  /** Ausente: no vino contrasena. Es distinto de una que vino mal (L13). */
  static missingPassword(field?: PasswordField): AuthenticationError {
    return new AuthenticationError(
      field === undefined
        ? "the request carried no password"
        : `the request carried no ${field} password`,
      "MissingPasswordError",
    );
  }

  /** Presente pero invalida, `null` incluido: texto vacio o algo que no es texto (L13). */
  static invalidPassword(field?: PasswordField): AuthenticationError {
    return new AuthenticationError(
      field === undefined
        ? "a password must be a string of text with at least one non-space character"
        : `the ${field} password must be a string of text with at least one non-space character`,
      "InvalidPlainPasswordError",
    );
  }

  /** La contrasena actual no verifica contra la credencial guardada. */
  static wrongPassword(): AuthenticationError {
    return new AuthenticationError(
      "the current password does not match the stored credential",
      "WrongPasswordError",
    );
  }
}
