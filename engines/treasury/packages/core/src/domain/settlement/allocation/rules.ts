import { ExchangeRate } from "@pazos-dev/money";
import type { Money } from "@pazos-dev/money";
import { DateRules, IdempotencyRules, MoneyRules, TextRules } from "../../shared/index.js";
import type { ObligationSnapshot } from "./value-objects/obligation-snapshot.js";
import { AllocationError } from "./errors.js";

export const ALLOCATION_SOURCE_KINDS = Object.freeze(["payment", "receipt"] as const);
export type AllocationSourceKind = (typeof ALLOCATION_SOURCE_KINDS)[number];

/** Reglas de la imputacion: origen, montos, moneda y conversion con tasa congelada (DT4). */
export class AllocationRules {
  private constructor() {}

  static sourceKind(hasPayment: boolean, hasReceipt: boolean): AllocationSourceKind {
    if (hasPayment && hasReceipt) {
      throw AllocationError.ambiguousSource();
    }
    if (!hasPayment && !hasReceipt) {
      throw AllocationError.missingSource();
    }
    return hasPayment ? "payment" : "receipt";
  }

  static idempotencyKey(value: unknown): string {
    if (!IdempotencyRules.isKey(value)) {
      throw AllocationError.invalidIdempotencyKey();
    }
    return value;
  }

  static paymentId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw AllocationError.invalidPaymentId();
    }
    return value;
  }

  static receiptId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw AllocationError.invalidReceiptId();
    }
    return value;
  }

  static date(value: unknown): string {
    if (!DateRules.isIsoDate(value)) {
      throw AllocationError.invalidDate();
    }
    return value;
  }

  static amount(value: unknown): Money {
    if (!MoneyRules.isPositiveMoney(value)) {
      throw AllocationError.invalidAmount();
    }
    return value;
  }

  static exchangeRate(value: unknown): ExchangeRate | null {
    if (value === undefined || value === null) {
      return null;
    }
    if (!(value instanceof ExchangeRate)) {
      throw AllocationError.invalidExchangeRate();
    }
    return value;
  }

  static resolveConversion(
    amount: Money,
    obligation: ObligationSnapshot,
    rate: ExchangeRate | null,
  ): { readonly appliedAmount: Money; readonly exchangeRate: ExchangeRate | null } {
    if (amount.currency.equals(obligation.currency)) {
      if (rate !== null) {
        throw AllocationError.unexpectedExchangeRate();
      }
      return { appliedAmount: amount, exchangeRate: null };
    }

    if (rate === null) {
      throw AllocationError.missingExchangeRate(amount.currency.code, obligation.currency.code);
    }
    if (!rate.from.equals(amount.currency) || !rate.to.equals(obligation.currency)) {
      throw AllocationError.exchangeRateMismatch();
    }
    const appliedAmount = rate.convert(amount);
    if (!MoneyRules.isPositiveMoney(appliedAmount)) {
      throw AllocationError.invalidConvertedAmount();
    }
    return { appliedAmount, exchangeRate: rate };
  }
}
