/** Reglas de texto que comparten las entidades. */
export class TextRules {
  private constructor() {}

  /** Texto obligatorio: string con algo ademas de espacios. */
  static isNonEmptyText(value: unknown): value is string {
    return typeof value === "string" && value.trim() !== "";
  }

  /** Recorta un texto libre ya validado; nunca se usa con identificadores opacos. */
  static normalizeText(value: string): string {
    return value.trim();
  }
}
