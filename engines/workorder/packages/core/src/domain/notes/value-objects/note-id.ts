import { TextRules } from "../../shared/rules/text.js";
import { NoteError } from "../errors.js";

/** Identificador opaco y estable: nunca se normaliza ni se supone un formato. */
export class NoteId {
  readonly value: string;

  constructor(value: string) {
    this.value = TextRules.requireText(value, () => NoteError.invalidId());
    Object.freeze(this);
  }

  equals(other: NoteId): boolean {
    return other instanceof NoteId && other.value === this.value;
  }
}
