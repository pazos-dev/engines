import { OrderError } from "../errors.js";

const FIRST_NUMBER = 1000;

/** Numero visible, correlativo por empresa (S29). El contador vive en el adaptador. */
export class OrderNumber {
  readonly value: number;

  constructor(value: number) {
    if (!Number.isSafeInteger(value) || value < FIRST_NUMBER) {
      throw OrderError.invalidNumber();
    }
    this.value = value;
    Object.freeze(this);
  }

  equals(other: OrderNumber): boolean {
    return other instanceof OrderNumber && other.value === this.value;
  }

  toString(): string {
    return `OT-${this.value}`;
  }
}
