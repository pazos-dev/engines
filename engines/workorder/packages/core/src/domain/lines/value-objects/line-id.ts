import { TextRules } from "../../shared/rules/text.js";
import { LineError } from "../errors.js";

/** Identificador opaco y estable: nunca se normaliza ni se supone un formato. */
export class LineId {
  readonly value: string;

  constructor(value: string) {
    this.value = TextRules.requireText(value, () => LineError.invalidId());
    Object.freeze(this);
  }

  equals(other: LineId): boolean {
    return other instanceof LineId && other.value === this.value;
  }
}
