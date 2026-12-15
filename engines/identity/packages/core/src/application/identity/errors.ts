import { MAX_PLAIN_PASSWORD_LENGTH } from "../../domain/credential/index.js";
import type { UserId } from "../../domain/shared/index.js";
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

  static passwordTooLong(maxLength = MAX_PLAIN_PASSWORD_LENGTH): RegistrationError {
    return new RegistrationError(
      `a password cannot be longer than ${maxLength} characters`,
      "PasswordTooLongError",
    );
  }
}

/** El campo de la contrasena que fallo. `undefined` es la del login, que el host no etiqueta. */
export type PasswordField = "current" | "new";

/**
 * Raiz de los errores de los casos de uso que prueban una contrasena: entrar y cambiarla.
 *
 * Un solo error para todo lo que puede salir mal al probar una credencial —correo desconocido,
 * credencial ausente, contrasena equivocada, usuario suspendido o dado de baja—. Es deliberado: si el
 * nombre del error cambiara segun cual de los cuatro fallo, la respuesta le diria a quien prueba
 * contrasenas que la cuenta existe, o que existe y esta activa. El mensaje tampoco los distingue.
 *
 * Los errores que **si** se distinguen —`notAMemberOfCompany` (S14) y la verificacion de correo de
 * S13 cuando entre— son posteriores a esa prueba: solo se responden con la contrasena ya verificada,
 * asi que quien los lee ya demostro que la cuenta es suya. Ahi distinguir es lo util —el host manda
 * al flujo de invitacion o al de verificacion en vez de dejar a la persona adivinando— y no le sirve
 * a nadie mas que a su dueno.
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

  static passwordTooLong(
    field?: PasswordField,
    maxLength = MAX_PLAIN_PASSWORD_LENGTH,
  ): AuthenticationError {
    return new AuthenticationError(
      field === undefined
        ? `a password cannot be longer than ${maxLength} characters`
        : `the ${field} password cannot be longer than ${maxLength} characters`,
      "PasswordTooLongError",
    );
  }

  /** La contrasena actual no verifica contra la credencial guardada. */
  static wrongPassword(): AuthenticationError {
    return new AuthenticationError(
      "the current password does not match the stored credential",
      "WrongPasswordError",
    );
  }

  /**
   * La contrasena verifico y el usuario no es miembro activo de la compania pedida (S14).
   *
   * Es distinguible a proposito, y solo porque llega **despues** de probar la contrasena: quien lo
   * recibe ya demostro que la cuenta es suya. Decirle "las credenciales no coinciden" seria mentira
   * —coinciden— y lo dejaria sin salida; con el nombre propio, el host puede ofrecerle entrar a otra
   * de sus companias o pedir la invitacion a esta.
   */
  static notAMemberOfCompany(): AuthenticationError {
    return new AuthenticationError(
      "the user is not an active member of the requested company",
      "NotAMemberOfCompanyError",
    );
  }

  /** La contrasena verifico, pero el usuario todavia no confirmo su correo (S13). */
  static emailNotVerified(): AuthenticationError {
    return new AuthenticationError(
      "the account email has not been verified",
      "EmailNotVerifiedError",
    );
  }
}

/**
 * Raiz de los errores de verificar el correo con el token que mando el host (D31, D32).
 *
 * El token se valida en dos tramos y cada uno falla con su nombre: la guarda de forma dice si falto
 * o vino mal (L13), y despues el desafio dice si existe para ese proposito. Un token que no
 * corresponde a ningun desafio de verificacion y uno emitido para recuperar la contrasena responden
 * **el mismo** error con el mismo mensaje: los dos son "este token no sirve para verificar", y
 * separarlos solo le contaria a quien prueba tokens que el suyo existe con otro proposito.
 *
 * Lo que el agregado decide —vencido, ya consumido— sale como error del dominio y no se reescribe
 * aca: son hechos del desafio, no de la capa de aplicacion.
 *
 * Ningun mensaje repite el token ni su hash: es un secreto bearer que viaja por correo (D37).
 */
export class EmailVerificationError extends ApplicationError {
  /** Ausente: el request no traia token. Distinto de uno que vino mal (L13). */
  static missingToken(): EmailVerificationError {
    return new EmailVerificationError(
      "the request carried no email verification token",
      "MissingChallengeTokenError",
    );
  }

  /** Presente pero invalido, `null` incluido: texto vacio o algo que no es texto (L13). */
  static invalidToken(): EmailVerificationError {
    return new EmailVerificationError(
      "a challenge token must be a string of text with at least one non-space character",
      "InvalidChallengeTokenError",
    );
  }

  /** El hash del token no corresponde a ningun desafio de verificacion guardado. */
  static unknownChallenge(): EmailVerificationError {
    return new EmailVerificationError(
      "the token does not match an email verification challenge in progress",
      "UnknownChallengeError",
    );
  }

  /** El desafio existe pero su usuario ya no: una fila borrada por fuera del motor. */
  static unknownUser(): EmailVerificationError {
    return new EmailVerificationError(
      "the challenge belongs to a user that no longer exists",
      "ChallengeUserNotFoundError",
    );
  }
}

/**
 * Raiz de los errores de recuperar la contrasena: pedir el enlace y canjearlo (D31, D33).
 *
 * `RequestPasswordReset` no tira ninguno de estos por una cuenta desconocida o inactiva: esos dos
 * desenlaces vuelven con la misma forma y sin token, que es la regla que corta la enumeracion de
 * cuentas. Los errores de token y de contrasena son del canje, donde ya hay un secreto en la mano.
 *
 * La contrasena usa los mismos dos nombres que el alta, el login y el cambio
 * (`MissingPasswordError`, `InvalidPlainPasswordError`) porque es la misma guarda: una sola regla de
 * que es una contrasena que vale la pena hashear. La politica de largo y de fuerza es del host.
 */
export class PasswordResetError extends ApplicationError {
  /** Ausente: el request no traia token. Distinto de uno que vino mal (L13). */
  static missingToken(): PasswordResetError {
    return new PasswordResetError(
      "the request carried no password reset token",
      "MissingChallengeTokenError",
    );
  }

  /** Presente pero invalido, `null` incluido: texto vacio o algo que no es texto (L13). */
  static invalidToken(): PasswordResetError {
    return new PasswordResetError(
      "a challenge token must be a string of text with at least one non-space character",
      "InvalidChallengeTokenError",
    );
  }

  /** El hash del token no corresponde a ningun desafio de recuperacion guardado. */
  static unknownChallenge(): PasswordResetError {
    return new PasswordResetError(
      "the token does not match a password reset challenge in progress",
      "UnknownChallengeError",
    );
  }

  /** El desafio existe pero su usuario ya no: una fila borrada por fuera del motor. */
  static unknownUser(): PasswordResetError {
    return new PasswordResetError(
      "the challenge belongs to a user that no longer exists",
      "ChallengeUserNotFoundError",
    );
  }

  /** Ausente: no vino contrasena. Es distinto de una que vino mal (L13). */
  static missingPassword(): PasswordResetError {
    return new PasswordResetError("the request carried no password", "MissingPasswordError");
  }

  /** Presente pero invalida, `null` incluido: texto vacio o algo que no es texto (L13). */
  static invalidPassword(): PasswordResetError {
    return new PasswordResetError(
      "a password must be a string of text with at least one non-space character",
      "InvalidPlainPasswordError",
    );
  }

  static passwordTooLong(maxLength = MAX_PLAIN_PASSWORD_LENGTH): PasswordResetError {
    return new PasswordResetError(
      `a password cannot be longer than ${maxLength} characters`,
      "PasswordTooLongError",
    );
  }
}

/**
 * Raiz de los errores del ciclo de vida de usuario a nivel plataforma (T3, S8).
 *
 * Estos casos de uso no tienen actor de compania: el host autoriza la administracion de la
 * plataforma antes de llamarlos. El motor cuida los invariantes del dominio —el usuario existe, la
 * transicion es legal y ninguna compania se queda sin owner activo— y no decide permisos de host.
 */
export class UserLifecycleError extends ApplicationError {
  static notFound(userId: UserId): UserLifecycleError {
    return new UserLifecycleError(
      `there is no user with the id ${userId.value}`,
      "UserNotFoundError",
    );
  }
}
