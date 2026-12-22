import { Decimal } from "@pazos-dev/money";
import { Money } from "@pazos-dev/money";

import { InvoiceLineSnapshot } from "./invoice-line-snapshot.js";
import { NoteError } from "./note-errors.js";
import type { SourceUsageTax } from "./source-usage.js";

const ZERO = Decimal.fromDecimal("0");
const MAX_BIGINT = 9_223_372_036_854_775_807n;

export interface NoteLineProps {
  readonly invoiceLineId: string;
  readonly sourceLineTotal: Money;
  readonly amount: Money;
  readonly net: Money;
  readonly taxes: readonly SourceUsageTax[];
  readonly snapshot: InvoiceLineSnapshot;
}

/** Linea inmutable de nota con snapshot historico de la linea de factura corregida. */
export class NoteLine {
  readonly invoiceLineId: string;
  readonly sourceLineTotal: Money;
  readonly amount: Money;
  readonly net: Money;
  readonly taxes: readonly SourceUsageTax[];
  readonly totalTax: Money;
  readonly total: Money;
  readonly snapshot: InvoiceLineSnapshot;

  constructor(props: NoteLineProps) {
    if (typeof props !== "object" || props === null) {
      throw NoteError.invalidLine("expected an object");
    }
    this.invoiceLineId = requireText(props.invoiceLineId, "invoiceLineId");
    if (!(props.snapshot instanceof InvoiceLineSnapshot)) {
      throw NoteError.invalidLine("snapshot must be an InvoiceLineSnapshot");
    }
    this.snapshot = props.snapshot;
    const currency = props.snapshot.price.applied.currency;
    if (!(props.sourceLineTotal instanceof Money)) {
      throw NoteError.invalidAmount("sourceLineTotal must be a Money");
    }
    requireSameCurrency(props.sourceLineTotal, currency, "sourceLineTotal");
    requireNonNegative(props.sourceLineTotal, "sourceLineTotal");
    if (!(props.amount instanceof Money)) {
      throw NoteError.invalidAmount("amount must be a Money");
    }
    requireSameCurrency(props.amount, currency, "amount");
    if (props.amount.minorUnits <= 0n || props.amount.minorUnits > MAX_BIGINT) {
      throw NoteError.invalidAmount("amount must be a positive BIGINT amount");
    }
    if (!(props.net instanceof Money)) {
      throw NoteError.invalidAmount("net must be a Money");
    }
    requireSameCurrency(props.net, currency, "net");
    requireNonNegative(props.net, "net");
    if (!Array.isArray(props.taxes)) {
      throw NoteError.invalidLine("taxes must be an array");
    }
    const seen = new Set<string>();
    const taxes = props.taxes.map((tax) => normalizeTax(tax, currency, seen));
    this.taxes = Object.freeze(
      taxes.toSorted((left, right) =>
        left.taxDefinitionId < right.taxDefinitionId
          ? -1
          : left.taxDefinitionId > right.taxDefinitionId
            ? 1
            : 0,
      ),
    );
    let totalTax = zeroMoney(currency);
    for (const tax of this.taxes) {
      totalTax = addMoney(totalTax, tax.amount, "totalTax");
    }
    this.totalTax = totalTax;
    this.total = addMoney(props.net, totalTax, "total");
    if (!this.total.equals(props.amount)) {
      throw NoteError.invalidLine("net plus taxes must equal the note line amount");
    }
    this.sourceLineTotal = props.sourceLineTotal;
    this.amount = props.amount;
    this.net = props.net;
    Object.freeze(this);
  }
}

function normalizeTax(
  tax: SourceUsageTax,
  currency: Money["currency"],
  seen: Set<string>,
): SourceUsageTax {
  if (typeof tax !== "object" || tax === null) {
    throw NoteError.invalidLine("each tax must be an object");
  }
  if (tax.status !== "taxed" && tax.status !== "exempt" && tax.status !== "notSubject") {
    throw NoteError.invalidLine(`unsupported tax status ${String(tax.status)}`);
  }
  if (tax.purchaseTreatment !== "credit" && tax.purchaseTreatment !== "cost") {
    throw NoteError.invalidLine("unsupported purchase tax treatment");
  }
  const taxDefinitionId = requireText(tax.taxDefinitionId, "taxDefinitionId");
  if (seen.has(taxDefinitionId)) {
    throw NoteError.invalidLine(`duplicate tax ${taxDefinitionId}`);
  }
  seen.add(taxDefinitionId);
  if (!(tax.rate instanceof Decimal) || tax.rate.compare(ZERO) < 0) {
    throw NoteError.invalidLine("tax rate must be a non-negative Decimal");
  }
  requireSameCurrency(tax.base, currency, "tax base");
  requireNonNegative(tax.base, "tax base");
  requireSameCurrency(tax.amount, currency, "tax amount");
  requireNonNegative(tax.amount, "tax amount");
  return Object.freeze({
    status: tax.status,
    taxDefinitionId,
    code: requireText(tax.code, "tax code"),
    name: requireText(tax.name, "tax name"),
    rate: tax.rate,
    purchaseTreatment: tax.purchaseTreatment,
    base: tax.base,
    amount: tax.amount,
  });
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw NoteError.invalidLine(`${field} must be a non-empty string`);
  }
  return value.trim();
}

export function requireSameCurrency(
  value: Money,
  currency: Money["currency"],
  field: string,
): void {
  if (!(value instanceof Money) || !value.currency.equals(currency)) {
    throw NoteError.invalidAmount(`${field} must use the note currency`);
  }
}

export function requireNonNegative(value: Money, field: string): void {
  if (value.minorUnits < 0n || value.minorUnits > MAX_BIGINT) {
    throw NoteError.invalidAmount(`${field} must be within the non-negative BIGINT range`);
  }
}

export function addMoney(left: Money, right: Money, detail: string): Money {
  if (!left.currency.equals(right.currency)) {
    throw NoteError.invalidAmount(`mixed currencies in ${detail}`);
  }
  const sum = left.minorUnits + right.minorUnits;
  if (sum < -MAX_BIGINT - 1n || sum > MAX_BIGINT) {
    throw NoteError.amountOverflow(detail);
  }
  return Money.fromMinorUnits(sum, left.currency);
}

export function zeroMoney(currency: Money["currency"]): Money {
  return Money.fromMinorUnits(0n, currency);
}
