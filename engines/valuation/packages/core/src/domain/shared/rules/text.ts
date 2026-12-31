/** Reglas de texto que comparten las entidades y objetos de valor. */
export class TextRules {
  private constructor() {}

  /** Texto obligatorio: string con contenido ademas de espacios. No recorta ni normaliza. */
  static isNonEmptyText(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
  }
}
