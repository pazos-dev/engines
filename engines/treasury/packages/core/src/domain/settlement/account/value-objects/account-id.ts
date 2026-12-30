import { TextRules } from "../../../shared/index.js";
import { AccountError } from "../errors.js";

/** Identidad opaca de una cuenta de caja o banco. */
export class AccountId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw AccountError.invalidId();
    }

    this.value = value;
    Object.freeze(this);
  }

  equals(other: AccountId): boolean {
    return other instanceof AccountId && this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
