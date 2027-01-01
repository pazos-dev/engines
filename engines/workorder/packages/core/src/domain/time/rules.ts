import { InstantRules } from "../shared/rules/instant.js";
import type { StoredTimeEntryDto, TimePeriod } from "./dto.js";
import { TimeEntryError } from "./errors.js";

/** Reglas de los periodos trabajados. */
export class TimeRules {
  private constructor() {}

  /** Milisegundos de un instante valido, no anterior a `notBefore`. */
  static requireTime(value: Date, notBefore?: number): number {
    const invalid = () => TimeEntryError.invalidPeriod();
    const time = InstantRules.requireInstant(value, invalid).getTime();
    if (notBefore !== undefined && time < notBefore) throw invalid();
    return time;
  }

  /**
   * Periodos ya trabajados de una misma carga: terminan despues de empezar, en orden, sin pisarse
   * entre si y no despues de `now`.
   */
  static requireWorked(
    values: readonly { readonly from: Date; readonly to: Date }[],
    now: number,
  ): readonly TimePeriod[] {
    if (!Array.isArray(values)) throw TimeEntryError.invalidPeriod();
    let previous = -Infinity;
    // El spread convierte los huecos en undefined, que map saltearia.
    const periods = [...values].map((value) => {
      const from = TimeRules.requireTime(value?.from, previous);
      const to = TimeRules.requireTime(value.to, from);
      if (to === from || to > now) throw TimeEntryError.invalidPeriod();
      previous = to;
      return Object.freeze({ from, to });
    });
    return Object.freeze(periods);
  }

  /** Rechaza lo guardado que el dominio no podria haber producido. */
  static requireStored(stored: StoredTimeEntryDto): void {
    const { source, status, periods, corrections, version } = stored;
    const running = status === "running";
    const text = (value: unknown) => typeof value === "string" && value.trim() !== "";
    // Solo el ultimo periodo de un cronometro corriendo queda abierto; lo cargado dura algo.
    const ordered = (list: readonly TimePeriod[], open: boolean, empty: boolean) => {
      let previous = -Infinity;
      return list.every(({ from, to }, index) => {
        const isOpen = open && index === list.length - 1;
        const valid =
          Number.isFinite(from) &&
          from >= previous &&
          (isOpen ? to === undefined : Number.isFinite(to) && (to as number) >= from) &&
          (empty || to !== from);
        previous = to ?? from;
        return valid;
      });
    };
    const valid =
      (source === "stopwatch" || (source === "manual" && status === "stopped")) &&
      (running || status === "paused" || status === "stopped") &&
      [stored.technicianId, stored.createdBy].every(text) &&
      Number.isFinite(stored.createdAt) &&
      periods.length > 0 &&
      ordered(periods, running, source === "stopwatch") &&
      (status === "stopped" || corrections.length === 0) &&
      corrections.every(
        (correction) =>
          text(correction.reason) &&
          text(correction.actorId) &&
          Number.isFinite(correction.at) &&
          ordered(correction.periods, false, false),
      ) &&
      Number.isInteger(version) &&
      version > corrections.length;
    if (!valid) throw TimeEntryError.invalidStoredState();
  }

  /** Lo que corre se cuenta hasta `now`. */
  static totalMs(periods: readonly TimePeriod[], now: number): number {
    return periods.reduce((total, { from, to }) => total + Math.max(0, (to ?? now) - from), 0);
  }
}
