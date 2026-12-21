import { ValidityWindowError } from "../errors/validity-window-error.js";

export interface ValidityWindowProps {
  readonly validFrom: Date;
  readonly validUntil?: Date | null | undefined;
}

function copyDate(value: unknown, field: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw ValidityWindowError.invalidDate(field);
  }
  return new Date(value.getTime());
}

/**
 * Vigencia de una configuracion o de una cotizacion [validFrom, validUntil).
 * `validUntil` nulo significa vigencia abierta; los instantes se copian para no compartir Date.
 */
export class ValidityWindow {
  readonly validFrom: Date;
  readonly validUntil: Date | null;

  constructor(props: ValidityWindowProps) {
    if (typeof props !== "object" || props === null) {
      throw ValidityWindowError.invalidDate("validFrom");
    }
    const from = copyDate(props.validFrom, "validFrom");
    const until =
      props.validUntil === undefined || props.validUntil === null
        ? null
        : copyDate(props.validUntil, "validUntil");

    if (until !== null && until.getTime() <= from.getTime()) {
      throw ValidityWindowError.invalidRange();
    }

    this.validFrom = from;
    this.validUntil = until;
    Object.freeze(this);
  }

  contains(at: Date): boolean {
    const instant = copyDate(at, "at").getTime();
    const from = this.validFrom.getTime();
    if (instant < from) {
      return false;
    }
    return this.validUntil === null || instant < this.validUntil.getTime();
  }

  equals(other: ValidityWindow): boolean {
    if (!(other instanceof ValidityWindow)) {
      return false;
    }
    const leftUntil = this.validUntil === null ? null : this.validUntil.getTime();
    const rightUntil = other.validUntil === null ? null : other.validUntil.getTime();
    return this.validFrom.getTime() === other.validFrom.getTime() && leftUntil === rightUntil;
  }
}
