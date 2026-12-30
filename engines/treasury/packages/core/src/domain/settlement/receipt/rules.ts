import { Currency } from "@pazos-dev/money";
import type { Money } from "@pazos-dev/money";
import { DateRules, IdempotencyRules, MoneyRules, TextRules } from "../../shared/index.js";
import type { Allocation } from "../allocation/index.js";
import { CancellationRules } from "../cancellation/index.js";
import type { Cancellation } from "../cancellation/index.js";
import { isPaymentMethod, type PaymentMethod } from "../payment-method.js";
import { ReceiptError } from "./errors.js";
import type { Receipt } from "./receipt.js";

export const RECEIPT_STATES = Object.freeze(["active", "cancelled"] as const);
export type ReceiptState = (typeof RECEIPT_STATES)[number];

/** Reglas del cobro: datos, moneda, clave idempotente y estado de anulacion. */
export class ReceiptRules {
  private constructor() {}

  static partyId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw ReceiptError.invalidPartyId();
    }
    return value;
  }

  static accountId(value: unknown): string | null {
    if (value === undefined || value === null) {
      return null;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw ReceiptError.invalidAccountId();
    }
    return value;
  }

  static method(value: unknown): PaymentMethod {
    if (!isPaymentMethod(value)) {
      throw ReceiptError.invalidMethod();
    }
    return value;
  }

  static date(value: unknown): string {
    if (!DateRules.isIsoDate(value)) {
      throw ReceiptError.invalidDate();
    }
    return value;
  }

  static amount(value: unknown): Money {
    if (!MoneyRules.isPositiveMoney(value)) {
      throw ReceiptError.invalidAmount();
    }
    return value;
  }

  static currency(value: unknown, amount: Money): Currency {
    if (value === undefined || value === null) {
      return amount.currency;
    }
    if (!(value instanceof Currency)) {
      throw ReceiptError.invalidCurrency();
    }
    if (!amount.currency.equals(value)) {
      throw ReceiptError.currencyMismatch();
    }
    return value;
  }

  static externalReference(value: unknown): string | null {
    if (value === undefined || value === null) {
      return null;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw ReceiptError.invalidReference();
    }
    return value;
  }

  static state(value: unknown = "active"): ReceiptState {
    for (const state of RECEIPT_STATES) {
      if (state === value) {
        return state;
      }
    }
    throw ReceiptError.invalidState();
  }

  static idempotencyKey(value: unknown): string {
    if (!IdempotencyRules.isKey(value)) {
      throw ReceiptError.invalidIdempotencyKey();
    }
    return value;
  }

  static isCancelled(receipt: Receipt, cancellations: readonly Cancellation[]): boolean {
    return (
      receipt.state === "cancelled" ||
      CancellationRules.isCancelled(cancellations, "receipt", receipt.id.value)
    );
  }

  static availableAmount(
    receipt: Receipt,
    allocations: readonly Allocation[],
    cancellations: readonly Cancellation[],
  ): Money {
    if (ReceiptRules.isCancelled(receipt, cancellations)) {
      return MoneyRules.zero(receipt.currency);
    }

    let consumed = MoneyRules.zero(receipt.currency);
    for (const allocation of allocations) {
      if (allocation.sourceKind !== "receipt" || allocation.receiptId === null) {
        continue;
      }
      if (!allocation.receiptId.equals(receipt.id)) {
        continue;
      }
      if (CancellationRules.isCancelled(cancellations, "allocation", allocation.id.value)) {
        continue;
      }
      if (!allocation.amount.currency.equals(receipt.currency)) {
        throw ReceiptError.currencyMismatch(
          `allocation ${allocation.id.value} uses another currency than receipt ${receipt.id.value}`,
        );
      }
      consumed = consumed.add(allocation.amount);
    }

    if (consumed.compare(receipt.amount) > 0) {
      throw ReceiptError.overAllocated(receipt.id.value);
    }
    return receipt.amount.subtract(consumed);
  }
}
