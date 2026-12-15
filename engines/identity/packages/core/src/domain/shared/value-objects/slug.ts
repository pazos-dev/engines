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
 * tenga que escapar. Todo lo que no sea letra o digito se vuelve separador. Si el resultado pasa el
 * largo del slug, se recorta en la ultima frontera de palabra: un nombre que `Company` acepta
 * (hasta 120) siempre tiene que poder vivir en una url (63), porque la derivacion es el unico
 * camino publico del alta.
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
 * Recorta un slug derivado al largo maximo en la ultima frontera de palabra dentro de la ventana.
 *
 * Sin frontera a la vista el corte es duro: la forma del slug (`SLUG_SHAPE`) se mantiene porque
 * nunca queda un guion al final. Un slug explicito no pasa por aca: `new Slug` sigue rechazando
 * los que vienen largos.
 */
function truncateAtWordBoundary(slug: string): string {
  if (slug.length <= MAX_SLUG_LENGTH) {
    return slug;
  }

  const window = slug.slice(0, MAX_SLUG_LENGTH + 1);
  const lastHyphen = window.lastIndexOf("-");

  return lastHyphen > 0 ? window.slice(0, lastHyphen) : window.slice(0, MAX_SLUG_LENGTH);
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

    return new Slug(truncateAtWordBoundary(slugify(name)));
  }

  equals(other: Slug): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
