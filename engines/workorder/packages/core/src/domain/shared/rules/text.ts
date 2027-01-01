import type { DomainError } from "../errors/index.js";

/** Reglas de texto que comparten las entidades y objetos de valor. */
export class TextRules {
  private constructor() {}

  /** Texto obligatorio: string con contenido ademas de espacios. No recorta ni normaliza. */
  static requireText(value: unknown, invalid: () => DomainError): string {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw invalid();
    }
    return value;
  }

  /** Mapa de atributos libres: copia congelada cuyos valores son texto. */
  static requireAttributes(
    value: Readonly<Record<string, unknown>>,
    invalid: () => DomainError,
  ): Readonly<Record<string, string>> {
    return Object.freeze(
      Object.fromEntries(
        Object.entries(value).map(([key, text]) => [key, TextRules.requireText(text, invalid)]),
      ),
    );
  }
}
