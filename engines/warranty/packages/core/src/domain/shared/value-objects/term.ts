import { TermError } from "../errors/index.js";
import { InstantRules } from "../rules/index.js";

/** Unidades soportadas de un plazo de garantia. */
export type TermUnit = "day" | "month" | "year";

export interface TermJSON {
  readonly length: number;
  readonly unit: TermUnit;
}

const MS_PER_DAY = 86_400_000;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/**
 * Plazo entero y positivo de una garantia.
 * El fin se calcula en UTC desde un instante explicito: dias suman dias UTC exactos y
 * meses/anios suman calendario con clamp al ultimo dia valido.
 */
export class Term {
  readonly length: number;
  readonly unit: TermUnit;

  constructor(length: unknown, unit: unknown) {
    if (typeof length !== "number" || !Number.isSafeInteger(length) || length <= 0) {
      throw TermError.invalidLength();
    }
    if (!isTermUnit(unit)) {
      throw TermError.invalidUnit();
    }

    this.length = length;
    this.unit = unit;
    Object.freeze(this);
  }

  endsAt(startsAt: Date): Date {
    const start = InstantRules.requireInstant(startsAt, TermError.invalidStart);
    if (this.unit === "day") {
      return addUtcDays(start, this.length);
    }

    const months = this.unit === "year" ? this.length * 12 : this.length;
    if (!Number.isSafeInteger(months)) {
      throw TermError.overflow();
    }
    return addUtcMonths(start, months);
  }

  equals(other: Term): boolean {
    return other instanceof Term && this.length === other.length && this.unit === other.unit;
  }

  toJSON(): TermJSON {
    return { length: this.length, unit: this.unit };
  }
}

function isTermUnit(value: unknown): value is TermUnit {
  return value === "day" || value === "month" || value === "year";
}

function addUtcDays(start: Date, days: number): Date {
  const delta = days * MS_PER_DAY;
  if (!Number.isSafeInteger(delta)) {
    throw TermError.overflow();
  }
  const result = new Date(start.getTime() + delta);
  if (!InstantRules.isInstant(result)) {
    throw TermError.overflow();
  }
  return result;
}

function addUtcMonths(start: Date, months: number): Date {
  const startYear = start.getUTCFullYear();
  const startMonth = start.getUTCMonth();
  const totalMonths = startYear * 12 + startMonth + months;
  if (!Number.isSafeInteger(totalMonths)) {
    throw TermError.overflow();
  }

  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = totalMonths - targetYear * 12;
  const targetDay = Math.min(start.getUTCDate(), daysInUtcMonth(targetYear, targetMonth));

  // setUTCFullYear evita el mapeo 0-99 -> 1900-1999 del constructor Date.UTC.
  const result = new Date(0);
  result.setUTCFullYear(targetYear, targetMonth, targetDay);
  result.setUTCHours(
    start.getUTCHours(),
    start.getUTCMinutes(),
    start.getUTCSeconds(),
    start.getUTCMilliseconds(),
  );
  if (!InstantRules.isInstant(result)) {
    throw TermError.overflow();
  }
  return result;
}

function daysInUtcMonth(year: number, month: number): number {
  if (month === 1 && isLeapYear(year)) {
    return 29;
  }
  const days = DAYS_IN_MONTH[month];
  if (days === undefined) {
    throw TermError.overflow();
  }
  return days;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}
