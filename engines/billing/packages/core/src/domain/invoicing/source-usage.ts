import { Currency, Decimal } from "@pazos-dev/money";
import type { Money } from "@pazos-dev/money";

import type {
  CalculatedLine,
  CommercialLineKind,
  DiscountInput,
  PriceSnapshot,
  PurchaseTaxTreatment,
  StockEffectInput,
  TaxApplicationInput,
  TaxApplicationStatus,
} from "../calculation/index.js";
import { InvoiceError } from "./invoice-errors.js";
import { addInvoiceMoney, requireNonNegativeMoney, zeroInvoiceMoney } from "./invoice-money.js";

export type InvoiceSourceType = "sale" | "purchase";

export interface SourceLineRef {
  readonly sourceType: InvoiceSourceType;
  readonly sourceId: string;
  readonly sourceLineId: string;
}

export interface SourceLineSnapshot extends SourceLineRef {
  readonly currency: Currency;
  readonly kind: CommercialLineKind;
  readonly sellableId: string | null;
  readonly description: string | null;
  readonly price: PriceSnapshot;
  readonly lineDiscount: DiscountInput | null;
  readonly taxes: readonly TaxApplicationInput[];
  readonly stockEffect: StockEffectInput | null;
  readonly calculation: CalculatedLine;
}

export interface SourceUsageTax {
  readonly status: TaxApplicationStatus;
  readonly taxDefinitionId: string;
  readonly code: string;
  readonly name: string;
  readonly rate: Decimal;
  readonly purchaseTreatment: PurchaseTaxTreatment;
  readonly base: Money;
  readonly amount: Money;
}

export interface SourceLineUsageProps extends SourceLineRef {
  readonly currency: Currency;
  readonly quantity: Decimal;
  readonly lineDiscount: Money;
  readonly globalDiscount: Money;
  readonly net: Money;
  readonly taxes?: readonly SourceUsageTax[] | undefined;
}

const ZERO_DECIMAL = Decimal.fromDecimal("0");
const TAX_STATUSES: readonly TaxApplicationStatus[] = ["taxed", "exempt", "notSubject"];

/** Consumo acumulado o imputacion parcial exacta de una linea de origen confirmada. */
export class SourceLineUsage {
  readonly sourceType: InvoiceSourceType;
  readonly sourceId: string;
  readonly sourceLineId: string;
  readonly currency: Currency;
  readonly quantity: Decimal;
  readonly lineDiscount: Money;
  readonly globalDiscount: Money;
  readonly net: Money;
  readonly taxes: readonly SourceUsageTax[];
  readonly totalTax: Money;
  readonly total: Money;

  constructor(props: SourceLineUsageProps) {
    if (typeof props !== "object" || props === null) {
      throw InvoiceError.invalidUsage("expected an object");
    }
    this.sourceType = requireSourceType(props.sourceType);
    this.sourceId = requireUsageText(props.sourceId, "sourceId");
    this.sourceLineId = requireUsageText(props.sourceLineId, "sourceLineId");
    if (!(props.currency instanceof Currency)) {
      throw InvoiceError.invalidUsage("currency must be a Currency");
    }
    this.currency = props.currency;
    if (!(props.quantity instanceof Decimal) || props.quantity.compare(ZERO_DECIMAL) < 0) {
      throw InvoiceError.invalidUsage("quantity must be a non-negative Decimal");
    }
    this.quantity = props.quantity;
    this.lineDiscount = requireNonNegativeMoney(props.lineDiscount, this.currency, "lineDiscount");
    this.globalDiscount = requireNonNegativeMoney(
      props.globalDiscount,
      this.currency,
      "globalDiscount",
    );
    this.net = requireNonNegativeMoney(props.net, this.currency, "net");
    this.taxes = normalizeUsageTaxes(props.taxes ?? [], this.currency);
    let totalTax = zeroInvoiceMoney(this.currency);
    for (const tax of this.taxes) {
      totalTax = addInvoiceMoney(totalTax, tax.amount, "totalTax");
    }
    this.totalTax = totalTax;
    this.total = addInvoiceMoney(this.net, totalTax, "total");
    Object.freeze(this);
  }

  static zero(ref: SourceLineRef, currency: Currency): SourceLineUsage {
    return new SourceLineUsage({
      sourceType: ref.sourceType,
      sourceId: ref.sourceId,
      sourceLineId: ref.sourceLineId,
      currency,
      quantity: ZERO_DECIMAL,
      lineDiscount: zeroInvoiceMoney(currency),
      globalDiscount: zeroInvoiceMoney(currency),
      net: zeroInvoiceMoney(currency),
      taxes: [],
    });
  }
}

export function sourceKeyOf(ref: SourceLineRef): string {
  return `${ref.sourceType}\u0000${ref.sourceId}\u0000${ref.sourceLineId}`;
}

export function requireSourceType(value: unknown): InvoiceSourceType {
  if (value !== "sale" && value !== "purchase") {
    throw InvoiceError.invalidSourceType(value);
  }
  return value;
}

export function requireUsageText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw InvoiceError.invalidUsage(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function normalizeUsageTaxes(
  entries: readonly SourceUsageTax[] | undefined,
  currency: Currency,
): readonly SourceUsageTax[] {
  if (entries === undefined) {
    return Object.freeze([]);
  }
  if (!Array.isArray(entries)) {
    throw InvoiceError.invalidUsage("taxes must be an array");
  }
  const seen = new Set<string>();
  const normalized = entries.map((entry) => {
    if (typeof entry !== "object" || entry === null) {
      throw InvoiceError.invalidUsage("each tax entry must be an object");
    }
    if (!TAX_STATUSES.includes(entry.status)) {
      throw InvoiceError.invalidUsage(`unsupported tax status ${String(entry.status)}`);
    }
    const taxDefinitionId = requireUsageText(entry.taxDefinitionId, "taxDefinitionId");
    if (seen.has(taxDefinitionId)) {
      throw InvoiceError.invalidUsage(`duplicate tax ${taxDefinitionId}`);
    }
    seen.add(taxDefinitionId);
    if (!(entry.rate instanceof Decimal)) {
      throw InvoiceError.invalidUsage("tax rate must be a Decimal");
    }
    if (entry.purchaseTreatment !== "credit" && entry.purchaseTreatment !== "cost") {
      throw InvoiceError.invalidUsage("unsupported purchase tax treatment");
    }
    return Object.freeze({
      status: entry.status,
      taxDefinitionId,
      code: requireUsageText(entry.code, "tax code"),
      name: requireUsageText(entry.name, "tax name"),
      rate: entry.rate,
      purchaseTreatment: entry.purchaseTreatment,
      base: requireNonNegativeMoney(entry.base, currency, "tax base"),
      amount: requireNonNegativeMoney(entry.amount, currency, "tax amount"),
    });
  });
  return Object.freeze(
    normalized.toSorted((left, right) =>
      left.taxDefinitionId < right.taxDefinitionId
        ? -1
        : left.taxDefinitionId > right.taxDefinitionId
          ? 1
          : 0,
    ),
  );
}
