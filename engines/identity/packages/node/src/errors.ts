export type PasswordHasherErrorCode = "PASSWORD_INVALID" | "PASSWORD_TOO_LONG" | "INVALID_OPTIONS";

/**
 * Error con nombre del hasher de referencia: entrada invalida o configuracion invalida.
 *
 * Un hash guardado ilegible no pasa por aca: `verify` responde `false` y `needsRehash` responde
 * `true`, porque el contrato del puerto prohibe que ese desenlace sea una excepcion.
 */
export class PasswordHasherError extends Error {
  readonly code: PasswordHasherErrorCode;

  private constructor(code: PasswordHasherErrorCode, message: string) {
    super(message);
    this.name = "PasswordHasherError";
    this.code = code;
  }

  static invalidPassword(): PasswordHasherError {
    return new PasswordHasherError("PASSWORD_INVALID", "the password must be a non-empty string");
  }

  static passwordTooLong(length: number, maxLength: number): PasswordHasherError {
    return new PasswordHasherError(
      "PASSWORD_TOO_LONG",
      `the password cannot exceed ${maxLength} characters, got ${length}`,
    );
  }

  static invalidOptions(reason: string): PasswordHasherError {
    return new PasswordHasherError("INVALID_OPTIONS", `invalid scrypt hasher options: ${reason}`);
  }
}
