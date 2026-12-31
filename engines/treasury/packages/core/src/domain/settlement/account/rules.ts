import { Currency } from "@pazos-dev/money";
import { TextRules } from "../../shared/index.js";
import { AccountError } from "./errors.js";

export const ACCOUNT_KINDS = Object.freeze(["cash", "bank"] as const);
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export const ACCOUNT_STATES = Object.freeze(["active", "closed"] as const);
export type AccountState = (typeof ACCOUNT_STATES)[number];

/** Reglas del agregado cuenta: cada validacion falla con `AccountError`. */
export class AccountRules {
  private constructor() {}

  static kind(value: unknown): AccountKind {
    for (const kind of ACCOUNT_KINDS) {
      if (kind === value) {
        return kind;
      }
    }
    throw AccountError.invalidKind();
  }

  static currency(value: unknown): Currency {
    if (!(value instanceof Currency)) {
      throw AccountError.invalidCurrency();
    }
    return value;
  }

  static state(value: unknown = "active"): AccountState {
    for (const state of ACCOUNT_STATES) {
      if (state === value) {
        return state;
      }
    }
    throw AccountError.invalidState();
  }

  static accountingReference(value: unknown): string | null {
    if (value === undefined || value === null) {
      return null;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw AccountError.invalidAccountingReference();
    }
    return value;
  }

  static assertOpen(state: AccountState, accountId: string): void {
    if (state === "closed") {
      throw AccountError.alreadyClosed(accountId);
    }
  }
}
