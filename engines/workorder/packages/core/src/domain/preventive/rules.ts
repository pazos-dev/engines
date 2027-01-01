import { Decimal } from "@pazos-dev/money";
import type {
  CalendarTrigger,
  PreventiveDue,
  PreventiveOccurrence,
  PreventiveProgress,
  StoredPreventiveOccurrenceDto,
  StoredPreventiveProgressDto,
  UsageTrigger,
  UsageTriggerDto,
} from "./dto.js";
import { CALENDAR_UNITS } from "./dto.js";
import { PreventivePlanError } from "./errors.js";
import { TextRules } from "../shared/rules/text.js";

const DAY_MS = 86_400_000;
const MAX_EVERY = 100_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

interface LocalDate {
  readonly year: number;
  /** De 0 a 11. */
  readonly month: number;
  readonly day: number;
}

/** Date.UTC toma los anios 0 a 99 como 1900 a 1999; setUTCFullYear no. */
function utcDay(year: number, month: number, day: number): number {
  return new Date(0).setUTCFullYear(year, month, day);
}

const format = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function parseDate(text: unknown): LocalDate | undefined {
  const match = typeof text === "string" ? DATE.exec(text) : null;
  if (match === null) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
  const valid = year >= 1 && format(utcDay(year, month, day)) === text;
  return valid ? { year, month, day } : undefined;
}

function zoneFormat(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "gregory",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

/** La fecha que marca el reloj de pared en la zona, con su horario de verano. */
function localDate(at: Date, timeZone: string): LocalDate {
  const parts = Object.fromEntries(
    zoneFormat(timeZone)
      .formatToParts(at)
      .map(({ type, value }) => [type, Number(value)]),
  );
  return { year: parts.year ?? 0, month: (parts.month ?? 1) - 1, day: parts.day ?? 1 };
}

/** El vencimiento numero `index`; un mes mas corto que el dia ancla vence en su ultimo dia. */
function occurrence(anchor: LocalDate, { every, unit }: CalendarTrigger, index: number): string {
  const { year, month, day } = anchor;
  if (unit === "day") return format(utcDay(year, month, day + index * every));
  const target = month + index * every;
  const last = new Date(utcDay(year, target + 1, 0)).getUTCDate();
  return format(utcDay(year, target, Math.min(day, last)));
}

/** Indice del ultimo vencimiento hasta `date`, o -1 si todavia no llego el primero. */
function indexAt(anchor: LocalDate, calendar: CalendarTrigger, date: LocalDate): number {
  const limit = format(utcDay(date.year, date.month, date.day));
  if (limit < format(utcDay(anchor.year, anchor.month, anchor.day))) return -1;
  const span =
    calendar.unit === "day"
      ? (utcDay(date.year, date.month, date.day) - utcDay(anchor.year, anchor.month, anchor.day)) /
        DAY_MS
      : (date.year - anchor.year) * 12 + date.month - anchor.month;
  const index = Math.floor(span / calendar.every);
  return occurrence(anchor, calendar, index) > limit ? index - 1 : index;
}

/** Cuantos intervalos enteros entran en `value - start`; negativo cuenta como ninguno. */
function intervals(value: Decimal, { startAt, every }: UsageTrigger): bigint {
  const span = value.subtract(startAt);
  if (span.coefficient <= 0n) return 0n;
  return (
    (span.coefficient * 10n ** BigInt(every.scale)) /
    (every.coefficient * 10n ** BigInt(span.scale))
  );
}

const threshold = ({ startAt, every }: UsageTrigger, index: bigint): Decimal =>
  startAt.add(every.multiply(Decimal.fromDecimal(index.toString())));

export class PreventiveRules {
  private constructor() {}

  static requireCalendar(value: CalendarTrigger): CalendarTrigger {
    const { startDate, every, unit, timeZone } = value ?? {};
    if (
      parseDate(startDate) === undefined ||
      !Number.isInteger(every) ||
      every < 1 ||
      every > MAX_EVERY ||
      !CALENDAR_UNITS.includes(unit)
    ) {
      throw PreventivePlanError.invalidCalendar();
    }
    TextRules.requireText(timeZone, () => PreventivePlanError.invalidTimeZone());
    try {
      zoneFormat(timeZone);
    } catch {
      throw PreventivePlanError.invalidTimeZone();
    }
    return Object.freeze({ startDate, every, unit, timeZone });
  }

  static requireUsage(value: UsageTriggerDto): UsageTrigger {
    const { every, unit, startAt = Decimal.fromDecimal("0") } = value ?? {};
    const invalid = () => PreventivePlanError.invalidUsage();
    if (!(every instanceof Decimal) || every.coefficient <= 0n) throw invalid();
    if (!(startAt instanceof Decimal) || startAt.coefficient < 0n) throw invalid();
    return Object.freeze({ every, unit: TextRules.requireText(unit, invalid), startAt });
  }

  /** Una lectura nunca baja: igual a la ultima se admite (R8). */
  static requireReading(value: unknown, last: Decimal | undefined): Decimal {
    if (!(value instanceof Decimal) || value.coefficient < 0n) {
      throw PreventivePlanError.invalidReading();
    }
    if (last !== undefined && value.compare(last) < 0) {
      throw PreventivePlanError.readingBelowLast();
    }
    return value;
  }

  /** Reconstruccion desde texto decimal; solo la usan los adaptadores. */
  static restoreProgress(stored: StoredPreventiveProgressDto): PreventiveProgress {
    const { lastReading, lastDueDate, lastThreshold } = stored;
    return {
      ...(lastReading === undefined ? {} : { lastReading: Decimal.fromDecimal(lastReading) }),
      ...(lastDueDate === undefined ? {} : { lastDueDate }),
      ...(lastThreshold === undefined ? {} : { lastThreshold: Decimal.fromDecimal(lastThreshold) }),
    };
  }

  /** Como restoreProgress, para una ocurrencia guardada. */
  static restoreOccurrence(stored: StoredPreventiveOccurrenceDto): PreventiveOccurrence {
    if (stored.kind === "calendar") return Object.freeze({ ...stored });
    return Object.freeze({
      ...stored,
      firstThreshold: Decimal.fromDecimal(stored.firstThreshold),
      threshold: Decimal.fromDecimal(stored.threshold),
    });
  }

  /** Todo lo vencido despues de `covered`, agrupado; nunca una fecha ya cubierta. */
  static calendarDue(
    calendar: CalendarTrigger,
    at: Date,
    covered: string | undefined,
  ): PreventiveDue | undefined {
    const anchor = parseDate(calendar.startDate);
    if (anchor === undefined) throw PreventivePlanError.invalidCalendar();
    const latest = indexAt(anchor, calendar, localDate(at, calendar.timeZone));
    if (latest < 0) return undefined;
    const done = covered === undefined ? undefined : parseDate(covered);
    const first = done === undefined ? 0 : indexAt(anchor, calendar, done) + 1;
    if (first > latest) return undefined;
    return {
      kind: "calendar",
      firstDueDate: occurrence(anchor, calendar, first),
      dueDate: occurrence(anchor, calendar, latest),
      covered: latest - first + 1,
    };
  }

  static usageDue(
    usage: UsageTrigger,
    reading: Decimal | undefined,
    covered: Decimal | undefined,
  ): PreventiveDue | undefined {
    if (reading === undefined) return undefined;
    const latest = intervals(reading, usage);
    const first = (covered === undefined ? 0n : intervals(covered, usage)) + 1n;
    if (first > latest) return undefined;
    const count = latest - first + 1n;
    if (count > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw PreventivePlanError.usageCountOutOfRange();
    }
    return {
      kind: "usage",
      firstThreshold: threshold(usage, first),
      threshold: threshold(usage, latest),
      covered: Number(count),
    };
  }
}
