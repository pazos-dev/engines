import type { ApplicationError } from "../shared/index.js";

/**
 * Los dos desenlaces que puede tener un token bearer que llega del borde (L13).
 *
 * Ausente y presente-pero-invalido son dos errores distintos y ninguno de los dos se convierte en
 * una busqueda: un token vacio normalizado a nada buscaria el desafio equivocado. Cada caso de uso
 * trae su propio vocabulario de error, asi que la guarda recibe las dos factories en vez de conocer
 * una jerarquia de errores, igual que `requirePlainPassword`.
 */
export interface ChallengeTokenErrors {
  readonly missing: () => ApplicationError;
  readonly invalid: () => ApplicationError;
}

/**
 * El token que llego por correo y va a buscar su desafio, sin tocarlo.
 *
 * No se recorta —el formato lo decide el generador, y un espacio puede ser parte del token— y no se
 * compara con nada aca: el caso de uso lo hashea con `TokenGenerator` y busca por ese hash, asi que
 * este modulo nunca ve un secreto guardado.
 */
export function requireChallengeToken(
  value: string | undefined,
  errors: ChallengeTokenErrors,
): string {
  if (value === undefined) {
    throw errors.missing();
  }

  if (typeof value !== "string" || value.trim() === "") {
    throw errors.invalid();
  }

  return value;
}
