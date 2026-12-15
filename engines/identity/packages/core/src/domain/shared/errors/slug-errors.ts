import { DomainError } from "./domain-error.js";

/**
 * Raiz de los errores del slug de compania.
 *
 * El slug es la parte de la url que eligen los humanos; dos companias no pueden compartirlo, pero
 * esa unicidad la sostiene la base (D35), no esta clase. Aca solo se decide la forma.
 */
export class SlugError extends DomainError {
  static invalid(message = "slug must be lower case words joined by single hyphens"): SlugError {
    return new SlugError(message, "InvalidSlugError");
  }

  static tooLong(maxLength: number): SlugError {
    return new SlugError(`slug cannot be longer than ${maxLength} characters`, "SlugTooLongError");
  }
}
