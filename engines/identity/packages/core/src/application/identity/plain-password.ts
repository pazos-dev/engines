import type { ApplicationError } from "../shared/index.js";

/**
 * Los dos desenlaces que puede tener una contrasena que llega del borde (L13).
 *
 * Ausente y presente-pero-invalida son dos errores distintos y ninguna de las dos se convierte en
 * un valor: una contrasena no se recorta —un espacio puede ser parte de ella—, no se completa y no
 * se cambia por vacio. Cada caso de uso trae su propio vocabulario de error, asi que la guarda
 * recibe las dos factories en vez de conocer una jerarquia de errores.
 */
export interface PlainPasswordErrors {
  readonly missing: () => ApplicationError;
  readonly invalid: () => ApplicationError;
}

/**
 * La contrasena que se va a hashear o a comparar, sin tocarla.
 *
 * Vive aca y no repetida en `Register`, `Login` y `ChangePassword`: son tres copias de la misma
 * regla y tres copias se desincronizan. La longitud y la fuerza son politica del host; el core solo
 * exige algo que valga la pena hashear.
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

  return value;
}
