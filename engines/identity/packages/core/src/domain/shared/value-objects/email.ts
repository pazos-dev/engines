import { EmailError } from "../errors/email-errors.js";
import { TextRules } from "../rules/text.js";

/** Limite practico de una direccion de correo (RFC 5321, camino de retorno). */
const MAX_EMAIL_LENGTH = 254;

/**
 * Ancho suficiente para rechazar lo que no es una direccion y no tanto como para inventar un
 * analizador de RFC: la prueba real de que el correo existe es el desafio de verificacion (D31).
 */
const ADDRESS_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Email de un usuario.
 *
 * Se normaliza al construir (recorte y minusculas) para que `Ana@Example.COM` y `ana@example.com`
 * sean el mismo usuario: D35 declara `user(email_normalizado)` unico, y esa unicidad solo sirve si
 * ambos lados comparan la misma forma.
 */
export class Email {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw EmailError.invalid();
    }

    const normalized = TextRules.normalizeCaseInsensitive(value);

    if (!TextRules.isWithinLength(normalized, MAX_EMAIL_LENGTH)) {
      throw EmailError.tooLong(MAX_EMAIL_LENGTH);
    }

    if (!ADDRESS_SHAPE.test(normalized)) {
      throw EmailError.invalid();
    }

    this.value = normalized;
    Object.freeze(this);
  }

  equals(other: Email): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
