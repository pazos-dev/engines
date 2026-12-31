import { TextRules } from "../../../shared/index.js";
import { ReconciliationError } from "../errors.js";

/** Identidad opaca de un registro de conciliacion manual. */
export class ReconciliationId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw ReconciliationError.invalidId();
    }

    this.value = value;
    Object.freeze(this);
  }

  equals(other: ReconciliationId): boolean {
    return other instanceof ReconciliationId && this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
