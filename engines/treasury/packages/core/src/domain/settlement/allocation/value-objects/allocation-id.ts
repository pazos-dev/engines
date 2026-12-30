import { TextRules } from "../../../shared/index.js";
import { AllocationError } from "../errors.js";

/** Identidad opaca de una imputacion. */
export class AllocationId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw AllocationError.invalidId();
    }

    this.value = value;
    Object.freeze(this);
  }

  equals(other: AllocationId): boolean {
    return other instanceof AllocationId && this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
