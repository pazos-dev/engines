import { DomainError } from "../shared/errors/domain-error.js";
import { SECRET_HASH_MAX_LENGTH, SECRET_HASH_MIN_LENGTH } from "../shared/rules/secret-hash.js";
import { MAX_PLAIN_PASSWORD_LENGTH } from "./rules.js";

/**
 * Raiz de los errores de la credencial.
 *
 * Un solo error con constructores nombrados: quien lo atrapa cubre cualquier regla rota del
 * agregado con un import. Ningun constructor recibe el hash ni la contrasena: los mensajes pueden
 * terminar en un log y esto es lo que protege la contrasena del usuario.
 */
export class CredentialError extends DomainError {
  static unknownAlgorithm(value: unknown): CredentialError {
    return new CredentialError(
      `unknown password algorithm ${String(value)}`,
      "UnknownCredentialAlgorithmError",
    );
  }

  static invalidPasswordHash(): CredentialError {
    return new CredentialError(
      `a password hash must be ${SECRET_HASH_MIN_LENGTH} to ${SECRET_HASH_MAX_LENGTH} characters of text without whitespace`,
      "InvalidCredentialPasswordHashError",
    );
  }

  static passwordTooLong(maxLength = MAX_PLAIN_PASSWORD_LENGTH): CredentialError {
    return new CredentialError(
      `a password cannot be longer than ${maxLength} characters`,
      "PasswordTooLongError",
    );
  }

  static invalidInstant(field: string, value: unknown): CredentialError {
    return new CredentialError(
      `credential ${field} must be a valid date, got ${String(value)}`,
      "InvalidCredentialInstantError",
    );
  }

  /** Los intentos fallidos de D34 son un contador: entero y nunca negativo. */
  static invalidFailedAttempts(value: unknown): CredentialError {
    return new CredentialError(
      `credential failed attempts must be a non-negative integer, got ${String(value)}`,
      "InvalidCredentialFailedAttemptsError",
    );
  }

  /**
   * La politica de fuerza bruta que llego del host no se puede aplicar (S4, A5).
   *
   * `reason` describe la regla rota y el mensaje no lleva la politica entera: un log que la repita no
   * aporta nada a la regla.
   */
  static invalidLockoutPolicy(reason: string, value: unknown): CredentialError {
    return new CredentialError(
      `lockout policy ${reason}, got ${String(value)}`,
      "InvalidLockoutPolicyError",
    );
  }
}
