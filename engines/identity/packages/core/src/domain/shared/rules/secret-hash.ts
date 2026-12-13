/**
 * Un hash mas corto que esto no es un hash, es una credencial adivinable guardada por error. El
 * algoritmo y su costo son del puerto de T8; aca solo se rechaza lo que no puede ser su resultado.
 */
export const SECRET_HASH_MIN_LENGTH = 32;

/** Holgura suficiente para hex o base64 de un digest de 256 bits, sin permitir un texto libre. */
export const SECRET_HASH_MAX_LENGTH = 512;

const WHITESPACE = /\s/;

/**
 * Forma del hash guardado: texto entre el minimo y el maximo, sin espacios adentro, validado sobre
 * el valor recortado que se persiste.
 *
 * Vive en `shared` porque T7 tiene tres agregados que guardan uno —credencial, sesion y desafio— y
 * tres copias del mismo limite es como se desincronizan. Es la misma forma que ya usa el token de
 * invitacion (T5): el token crudo nunca entra al dominio, entra el resultado del hasher.
 */
export class SecretHashRules {
  private constructor() {}

  static isSecretHash(value: unknown): value is string {
    if (typeof value !== "string") {
      return false;
    }

    const hash = value.trim();

    return (
      hash.length >= SECRET_HASH_MIN_LENGTH &&
      hash.length <= SECRET_HASH_MAX_LENGTH &&
      !WHITESPACE.test(hash)
    );
  }
}
