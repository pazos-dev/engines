import { TextRules } from "../../shared/rules/text.js";
import { AppointmentError } from "../errors.js";

/** Identificador opaco de un turno. */
export class AppointmentId {
  readonly value: string;

  constructor(value: string) {
    this.value = TextRules.requireText(value, () => AppointmentError.invalidId());
    Object.freeze(this);
  }

  equals(other: AppointmentId): boolean {
    return this.value === other.value;
  }
}
