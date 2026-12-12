import { SlugError } from "../errors/slug-errors.js";
import { TextRules } from "../rules/text.js";

/** Largo de la parte de la url que elige el humano: 63, como una etiqueta de dominio. */
const MAX_SLUG_LENGTH = 63;

const SLUG_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Marcas diacriticas que quedan sueltas despues de descomponer un texto en NFD. */
const DIACRITICS = /[\u0300-\u036f]/g;

/**
 * Deriva la forma del slug desde el nombre: minusculas, sin acentos, palabras unidas por un guion.
 *
 * Se usa la descomposicion NFD para que `Ñandú` termine en `nandu` y no en un texto que la url
 * tenga que escapar. Todo lo que no sea letra o digito se vuelve separador.
 */
function slugify(name: string): string {
  return name
    .normalize("NFD")
    .replace(DIACRITICS, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Slug de compania.
 *
 * Dos companias de motores distintos pueden compartir slug: la unicidad la sostiene la base (D35).
 * Aca se decide la forma y nada mas, para que un slug guardado siempre pueda leerse en una url.
 */
export class Slug {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw SlugError.invalid();
    }

    const normalized = TextRules.normalizeText(value);

    if (!TextRules.isWithinLength(normalized, MAX_SLUG_LENGTH)) {
      throw SlugError.tooLong(MAX_SLUG_LENGTH);
    }

    if (!SLUG_SHAPE.test(normalized)) {
      throw SlugError.invalid();
    }

    this.value = normalized;
    Object.freeze(this);
  }

  static fromName(name: string): Slug {
    if (!TextRules.isNonEmptyText(name)) {
      throw SlugError.invalid();
    }

    return new Slug(slugify(name));
  }

  equals(other: Slug): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
