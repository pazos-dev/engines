/** Reglas de instante que comparten los agregados de T7. */
export class InstantRules {
  private constructor() {}

  /** Un instante es un `Date` con un tiempo real: `new Date(NaN)` no es una fecha. */
  static isInstant(value: unknown): value is Date {
    return value instanceof Date && !Number.isNaN(value.getTime());
  }
}
