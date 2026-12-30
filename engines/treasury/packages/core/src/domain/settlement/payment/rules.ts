import { Currency } from "@pazos-dev/money";
import type { Money } from "@pazos-dev/money";
import { DateRules, IdempotencyRules, MoneyRules, TextRules } from "../../shared/index.js";
import type { Allocation } from "../allocation/index.js";
import { CancellationRules } from "../cancellation/index.js";
import type { Cancellation } from "../cancellation/index.js";
import { isPaymentMethod, type PaymentMethod } from "../payment-method.js";
import { PaymentError } from "./errors.js";
import type { Payment } from "./payment.js";

export const PAYMENT_STATES = Object.freeze(["active", "cancelled"] as const);
export type PaymentState = (typeof PAYMENT_STATES)[number];

/** Reglas del pago: datos, moneda, clave idempotente y disponible del anticipo (DT3). */
export class PaymentRules {
  private constructor() {}

  static partyId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw PaymentError.invalidPartyId();
    }
    return value;
  }

  static accountId(value: unknown): string | null {
    if (value === undefined || value === null) {
      return null;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw PaymentError.invalidAccountId();
    }
    return value;
  }

  static method(value: unknown): PaymentMethod {
    if (!isPaymentMethod(value)) {
      throw PaymentError.invalidMethod();
    }
    return value;
  }

  static date(value: unknown): string {
    if (!DateRules.isIsoDate(value)) {
      throw PaymentError.invalidDate();
    }
    return value;
  }

  static amount(value: unknown): Money {
    if (!MoneyRules.isPositiveMoney(value)) {
      throw PaymentError.invalidAmount();
    }
    return value;
  }

  static currency(value: unknown, amount: Money): Currency {
    if (value === undefined || value === null) {
      return amount.currency;
    }
    if (!(value instanceof Currency)) {
      throw PaymentError.invalidCurrency();
    }
    if (!amount.currency.equals(value)) {
      throw PaymentError.currencyMismatch();
    }
    return value;
  }

  static externalReference(value: unknown): string | null {
    if (value === undefined || value === null) {
      return null;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw PaymentError.invalidReference();
    }
    return value;
  }

  static state(value: unknown = "active"): PaymentState {
    for (const state of PAYMENT_STATES) {
      if (state === value) {
        return state;
      }
    }
    throw PaymentError.invalidState();
  }

  static idempotencyKey(value: unknown): string {
    if (!IdempotencyRules.isKey(value)) {
      throw PaymentError.invalidIdempotencyKey();
    }
    return value;
  }

  static isCancelled(payment: Payment, cancellations: readonly Cancellation[]): boolean {
    return (
      payment.state === "cancelled" ||
      CancellationRules.isCancelled(cancellations, "payment", payment.id.value)
    );
  }

  static availableAmount(
    payment: Payment,
    allocations: readonly Allocation[],
    cancellations: readonly Cancellation[],
  ): Money {
    if (PaymentRules.isCancelled(payment, cancellations)) {
      return MoneyRules.zero(payment.currency);
    }

    let consumed = MoneyRules.zero(payment.currency);
    for (const allocation of allocations) {
      if (allocation.sourceKind !== "payment" || allocation.paymentId === null) {
        continue;
      }
      if (!allocation.paymentId.equals(payment.id)) {
        continue;
      }
      if (CancellationRules.isCancelled(cancellations, "allocation", allocation.id.value)) {
        continue;
      }
      if (!allocation.amount.currency.equals(payment.currency)) {
        throw PaymentError.currencyMismatch(
          `allocation ${allocation.id.value} uses another currency than payment ${payment.id.value}`,
        );
      }
      consumed = consumed.add(allocation.amount);
    }

    if (consumed.compare(payment.amount) > 0) {
      throw PaymentError.overAllocated(payment.id.value);
    }
    return payment.amount.subtract(consumed);
  }
}
