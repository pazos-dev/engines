import { DomainError } from "./domain-error.js";

/**
 * Raiz de los errores de la clave de permiso.
 *
 * La clave es texto opaco que declara el host (D28): aca se valida la forma y nada mas. Ninguna clave
 * de negocio vive en el motor, asi que ningun mensaje nombra la de otro modulo.
 */
export class PermissionKeyError extends DomainError {
  static invalid(
    message = "a permission key needs at least two lower case dotted segments",
  ): PermissionKeyError {
    return new PermissionKeyError(message, "InvalidPermissionKeyError");
  }

  static tooLong(maxLength: number): PermissionKeyError {
    return new PermissionKeyError(
      `a permission key cannot be longer than ${maxLength} characters`,
      "PermissionKeyTooLongError",
    );
  }
}
