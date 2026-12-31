import { TextRules } from "../../../shared/index.js";
import { ReceiptError } from "../errors.js";

/** Identidad opaca de un cobro. */
export class ReceiptId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw ReceiptError.invalidId();
    }

    this.value = value;
    Object.freeze(this);
  }

  equals(other: ReceiptId): boolean {
    return other instanceof ReceiptId && this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
