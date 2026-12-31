import { TextRules } from "../../../shared/index.js";
import { CancellationError } from "../errors.js";

/** Identidad opaca de una anulacion registrada como movimiento inverso. */
export class CancellationId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw CancellationError.invalidId();
    }

    this.value = value;
    Object.freeze(this);
  }

  equals(other: CancellationId): boolean {
    return other instanceof CancellationId && this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
