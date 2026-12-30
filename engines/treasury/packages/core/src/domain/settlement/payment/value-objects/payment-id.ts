import { TextRules } from "../../../shared/index.js";
import { PaymentError } from "../errors.js";

/** Identidad opaca de un pago. */
export class PaymentId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw PaymentError.invalidId();
    }

    this.value = value;
    Object.freeze(this);
  }

  equals(other: PaymentId): boolean {
    return other instanceof PaymentId && this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
