/** Reglas de texto que comparten las entidades. */
export class TextRules {
  private constructor() {}

  /** Texto obligatorio: string y con algo ademas de espacios. */
  static isNonEmptyText(value: unknown): value is string {
    return typeof value === "string" && value.trim() !== "";
  }

  /** Recorta un texto ya validado; el contenido semantico lo decide la regla de cada entidad. */
  static normalizeText(value: string): string {
    return value.trim();
  }

  /** Recorta y pasa a minusculas: la forma en que dos emails iguales se vuelven el mismo string. */
  static normalizeCaseInsensitive(value: string): string {
    return TextRules.normalizeText(value).toLowerCase();
  }

  static isWithinLength(value: string, maxLength: number): boolean {
    return value.length <= maxLength;
  }
}
