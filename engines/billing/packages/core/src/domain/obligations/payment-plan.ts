import { Money } from "@pazos-dev/money";
import type { Currency } from "@pazos-dev/money";

import { isIsoDate } from "../shared/rules/iso-date.js";
import { ObligationError } from "./errors.js";
import { PaymentObligation, type ObligationDirection } from "./payment-obligation.js";

export interface PaymentPlanSingleInput {
  readonly dueDate: string;
}

export interface PaymentPlanInstallmentInput {
  readonly dueDate: string;
  readonly amount?: Money | undefined;
}

export interface PaymentPlanInstallmentsInput {
  readonly installments: readonly PaymentPlanInstallmentInput[];
}

export type PaymentPlanInput = PaymentPlanSingleInput | PaymentPlanInstallmentsInput;

export interface ObligationSource {
  readonly invoiceId: string;
  readonly direction: "sale" | "purchase";
  readonly partyId: string;
}

const MAX_BIGINT = 9_223_372_036_854_775_807n;

/** Expande el plan de cuotas a obligaciones con importes exactos e ids deterministas. */
export class PaymentPlan {
  private constructor() {}

  static obligations(
    source: ObligationSource,
    total: Money,
    plan: PaymentPlanInput,
  ): readonly PaymentObligation[] {
    if (typeof source !== "object" || source === null) {
      throw ObligationError.invalidPaymentPlan("obligation source must be an object");
    }
    const invoiceId = requireSourceText(source.invoiceId, ObligationError.invalidInvoiceId);
    const partyId = requireSourceText(source.partyId, ObligationError.invalidPartyId);
    const direction = obligationDirection(source.direction);
    if (!(total instanceof Money)) {
      throw ObligationError.invalidAmount("total must be a Money");
    }
    if (total.minorUnits <= 0n || total.minorUnits > MAX_BIGINT) {
      throw ObligationError.invalidAmount("total must be a positive BIGINT amount");
    }
    if (typeof plan !== "object" || plan === null || Array.isArray(plan)) {
      throw ObligationError.invalidPaymentPlan("plan must be an object");
    }
    const record = plan as { readonly dueDate?: unknown; readonly installments?: unknown };
    const hasDueDate = record.dueDate !== undefined;
    const hasInstallments = record.installments !== undefined;
    if (hasDueDate === hasInstallments) {
      throw ObligationError.invalidPaymentPlan(
        "plan must provide exactly one of dueDate or installments",
      );
    }
    if (hasDueDate) {
      const dueDate = requireDueDate(record.dueDate);
      const obligation = buildObligation({
        invoiceId,
        direction,
        partyId,
        amount: total,
        dueDate,
        sequence: 1,
      });
      return Object.freeze([obligation]);
    }
    if (!Array.isArray(record.installments) || record.installments.length === 0) {
      throw ObligationError.invalidPaymentPlan("installments must be a non-empty array");
    }
    const explicit: (Money | null)[] = [];
    const dueDates: string[] = [];
    let explicitSum = 0n;
    let omitted = 0;
    for (const entry of record.installments as readonly unknown[]) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        throw ObligationError.invalidPaymentPlan("each installment must be an object");
      }
      const item = entry as { readonly dueDate?: unknown; readonly amount?: unknown };
      dueDates.push(requireDueDate(item.dueDate));
      if (item.amount === undefined) {
        explicit.push(null);
        omitted += 1;
        continue;
      }
      const amount = requireInstallmentAmount(item.amount, total.currency);
      explicit.push(amount);
      explicitSum += amount.minorUnits;
      if (explicitSum > MAX_BIGINT) {
        throw ObligationError.invalidAmount("installments overflow the BIGINT range");
      }
    }
    const amounts: Money[] = [];
    if (omitted === 0) {
      if (explicitSum !== total.minorUnits) {
        throw ObligationError.invalidPaymentPlan(
          "explicit installment amounts must sum exactly the invoice total",
        );
      }
      for (const amount of explicit) {
        if (amount === null) {
          throw new Error("invariant: explicit installment missing");
        }
        amounts.push(amount);
      }
    } else {
      const remaining = total.minorUnits - explicitSum;
      if (remaining <= 0n || remaining < BigInt(omitted)) {
        throw ObligationError.invalidPaymentPlan(
          "remaining total cannot fund every omitted installment",
        );
      }
      const distributed = Money.fromMinorUnits(remaining, total.currency).allocate(omitted);
      let cursor = 0;
      for (const amount of explicit) {
        if (amount !== null) {
          amounts.push(amount);
          continue;
        }
        const part = distributed[cursor];
        if (part === undefined || part.minorUnits <= 0n) {
          throw ObligationError.invalidPaymentPlan(
            "omitted installments must each receive a positive amount",
          );
        }
        amounts.push(part);
        cursor += 1;
      }
    }
    const obligations = amounts.map((amount, index) =>
      buildObligation({
        invoiceId,
        direction,
        partyId,
        amount,
        dueDate: dueDates[index] ?? "",
        sequence: index + 1,
      }),
    );
    return Object.freeze(obligations);
  }
}

function buildObligation(input: {
  readonly invoiceId: string;
  readonly direction: ObligationDirection;
  readonly partyId: string;
  readonly amount: Money;
  readonly dueDate: string;
  readonly sequence: number;
}): PaymentObligation {
  return new PaymentObligation({
    id: `${input.invoiceId}#${String(input.sequence)}`,
    invoiceId: input.invoiceId,
    direction: input.direction,
    partyId: input.partyId,
    amount: input.amount,
    dueDate: input.dueDate,
    kind: "invoice",
    sequence: input.sequence,
  });
}

function obligationDirection(direction: unknown): ObligationDirection {
  if (direction === "sale") return "receivable";
  if (direction === "purchase") return "payable";
  throw ObligationError.invalidPaymentPlan("direction must be sale or purchase");
}

function requireDueDate(value: unknown): string {
  if (!isIsoDate(value)) {
    throw ObligationError.invalidDueDate("dueDate must be a valid YYYY-MM-DD date");
  }
  return value;
}

function requireInstallmentAmount(value: unknown, currency: Currency): Money {
  if (!(value instanceof Money)) {
    throw ObligationError.invalidAmount("installment amount must be a Money");
  }
  if (!value.currency.equals(currency)) {
    throw ObligationError.invalidAmount("installment amount must use the invoice currency");
  }
  if (value.minorUnits <= 0n || value.minorUnits > MAX_BIGINT) {
    throw ObligationError.invalidAmount("installment amount must be positive");
  }
  return value;
}

function requireSourceText(value: unknown, create: () => ObligationError): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw create();
  }
  return value.trim();
}
