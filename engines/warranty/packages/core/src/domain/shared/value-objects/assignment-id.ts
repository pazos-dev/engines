import { AssignmentIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de una asignacion de politica; no se interpreta ni normaliza. */
export class AssignmentId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): AssignmentId {
    if (!TextRules.isNonEmptyText(value)) {
      throw AssignmentIdError.invalid();
    }
    return new AssignmentId(value);
  }

  equals(other: AssignmentId): boolean {
    return other instanceof AssignmentId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
