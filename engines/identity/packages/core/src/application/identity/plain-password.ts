import { MAX_PLAIN_PASSWORD_LENGTH } from "../../domain/credential/index.js";
import type { ApplicationError } from "../shared/index.js";

/**
 * Los tres desenlaces que puede tener una contrasena que llega del borde (L13).
 *
 * Ausente, presente-pero-invalida y presente-pero-demasiado-larga son tres errores distintos y
 * ninguno se convierte en un valor: una contrasena no se recorta —un espacio puede ser parte de
 * ella—, no se completa y no se cambia por vacio. La longitud maxima sale del dominio (`512`, el
 * limite del hasher de referencia): validarla aca evita que el puerto tire un error crudo del KDF.
 * Cada caso de uso trae su propio vocabulario de error, asi que la guarda recibe las factories en
 * vez de conocer una jerarquia de errores.
 */
export interface PlainPasswordErrors {
  readonly missing: () => ApplicationError;
  readonly invalid: () => ApplicationError;
  readonly tooLong: () => ApplicationError;
}

/**
 * La contrasena que se va a hashear o a comparar, sin tocarla.
 *
 * Vive aca y no repetida en `Register`, `Login`, `ChangePassword` y `ResetPassword`: son cuatro
 * copias de la misma regla y cuatro copias se desincronizan. La longitud maxima es una regla del
 * dominio (`MAX_PLAIN_PASSWORD_LENGTH`); la fuerza y el largo minimo son politica del host.
 */
export function requirePlainPassword(
  value: string | undefined,
  errors: PlainPasswordErrors,
): string {
  if (value === undefined) {
    throw errors.missing();
  }

  if (typeof value !== "string" || value.trim() === "") {
    throw errors.invalid();
  }

  if (value.length > MAX_PLAIN_PASSWORD_LENGTH) {
    throw errors.tooLong();
  }

  return value;
}
