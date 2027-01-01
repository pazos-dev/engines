import { InstantRules } from "../shared/rules/instant.js";
import { APPOINTMENT_STATUSES } from "./dto.js";
import type { StoredAppointmentDto } from "./dto.js";
import { AppointmentError } from "./errors.js";

/** Reglas de los turnos. */
export class AppointmentRules {
  private constructor() {}

  /** Milisegundos de un instante valido. */
  static requireTime(value: unknown): number {
    return InstantRules.requireInstant(value, () => AppointmentError.invalidPeriod()).getTime();
  }

  /** Periodo semiabierto [from, to) con from < to (R8). */
  static requirePeriod(from: unknown, to: unknown): { readonly from: number; readonly to: number } {
    const period = {
      from: AppointmentRules.requireTime(from),
      to: AppointmentRules.requireTime(to),
    };
    if (period.to <= period.from) throw AppointmentError.invalidPeriod();
    return period;
  }

  /** Rechaza lo guardado que el dominio no podria haber producido. */
  static requireStored(stored: StoredAppointmentDto): void {
    const { status, cancellation, from, to, version, lineId } = stored;
    const text = (value: unknown) => typeof value === "string" && value.trim() !== "";
    const valid =
      APPOINTMENT_STATUSES.includes(status) &&
      [stored.technicianId, stored.place, stored.createdBy].every(text) &&
      (lineId === undefined || text(lineId)) &&
      Number.isFinite(from) &&
      Number.isFinite(to) &&
      from < to &&
      Number.isFinite(stored.createdAt) &&
      (status === "cancelled") === (cancellation !== undefined) &&
      (cancellation === undefined ||
        (text(cancellation.reason) &&
          text(cancellation.actorId) &&
          Number.isFinite(cancellation.at))) &&
      Number.isInteger(version) &&
      version >= 1;
    if (!valid) throw AppointmentError.invalidStoredState();
  }
}
