import { TextRules } from "../../shared/rules/text.js";
import { OutputError } from "../errors.js";

/** Identificador opaco y estable de una salida dentro de su orden. */
export class OutputId {
  readonly value: string;

  constructor(value: string) {
    this.value = TextRules.requireText(value, () => OutputError.invalidId());
    Object.freeze(this);
  }

  equals(other: OutputId): boolean {
    return other instanceof OutputId && other.value === this.value;
  }
}
