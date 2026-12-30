/** Fecha calendario ISO `YYYY-MM-DD` estricta, sin desbordes ni formatos alternativos. */
export class DateRules {
  private constructor() {}

  static isIsoDate(value: unknown): value is string {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return false;
    }
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime())) {
      return false;
    }
    return parsed.toISOString().slice(0, 10) === value;
  }
}
