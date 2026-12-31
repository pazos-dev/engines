/** Reglas de claves y huellas idempotentes; la clave es texto opaco sin normalizar. */
export class IdempotencyRules {
  private constructor() {}

  static isKey(value: unknown): value is string {
    return typeof value === "string" && value.trim() !== "";
  }

  static isFingerprint(value: unknown): value is string {
    return typeof value === "string" && value.trim() !== "";
  }
}
