import { TextRules } from "../../shared/rules/text.js";
import { TimeEntryError } from "../errors.js";

/** Identificador opaco de una carga de tiempo. */
export class TimeEntryId {
  readonly value: string;

  constructor(value: string) {
    this.value = TextRules.requireText(value, () => TimeEntryError.invalidId());
    Object.freeze(this);
  }

  equals(other: TimeEntryId): boolean {
    return this.value === other.value;
  }
}
