import { TextRules } from "../../shared/rules/text.js";
import { IntakeError } from "../errors.js";

/** Identificador opaco y estable: nunca se normaliza ni se supone un formato. */
export class IntakeId {
  readonly value: string;

  constructor(value: string) {
    this.value = TextRules.requireText(value, () => IntakeError.invalidId());
    Object.freeze(this);
  }

  equals(other: IntakeId): boolean {
    return other instanceof IntakeId && other.value === this.value;
  }
}
