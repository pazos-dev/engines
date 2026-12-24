import { Decimal, Money } from "@pazos-dev/money";

import type { InvoiceLine } from "./invoice-line.js";
import { NoteError } from "./note-errors.js";
import { NoteLine, addMoney, requireNonNegative, zeroMoney } from "./note-line.js";
import type { SourceUsageTax } from "./source-usage.js";
import type { NoteKind } from "./note.js";

export interface NoteCreditState {
  readonly net: Money;
  readonly taxes: readonly SourceUsageTax[];
  readonly total: Money;
}

export interface NoteAllocationInput {
  readonly kind: NoteKind;
  readonly sourceLine: InvoiceLine;
  readonly amount: Money;
  readonly credited?: NoteCreditState | null | undefined;
}

export interface NoteAllocationResult {
  readonly line: NoteLine;
  readonly credited: NoteCreditState | null;
}

/**
 * Reparte el importe de una nota entre neto e impuestos usando el snapshot historico de la
 * factura origen. Las notas de credito acumulan contra el remanente exacto de cada linea.
 */
export class NoteAllocator {
  private constructor() {}

  static allocate(input: NoteAllocationInput): NoteAllocationResult {
    if (typeof input !== "object" || input === null) {
      throw NoteError.invalidLine("allocation input must be an object");
    }
    const source = input.sourceLine;
    const currency = source.total.currency;
    if (!(input.amount instanceof Money) || !input.amount.currency.equals(currency)) {
      throw NoteError.invalidAmount("amount must be a Money in the invoice currency");
    }
    if (input.amount.minorUnits <= 0n) {
      throw NoteError.invalidAmount("amount must be greater than zero");
    }
    if (input.kind === "credit") {
      return allocateCredit(input, source, currency);
    }
    if (input.kind === "debit") {
      return allocateDebit(input, source, currency);
    }
    throw NoteError.invalidKind(input.kind);
  }
}

function allocateCredit(
  input: NoteAllocationInput,
  source: InvoiceLine,
  currency: Money["currency"],
): NoteAllocationResult {
  const before = input.credited;
  if (before === undefined || before === null) {
    throw NoteError.invalidLine("credit allocation requires the accumulated credit state");
  }
  requireStateCurrency(before, currency);
  const beforeTaxes = new Map(before.taxes.map((tax) => [tax.taxDefinitionId, tax]));
  const sourceTaxIds = new Set(source.taxes.map((tax) => tax.taxDefinitionId));
  for (const tax of before.taxes) {
    if (!sourceTaxIds.has(tax.taxDefinitionId)) {
      throw NoteError.invalidLine(`credited tax ${tax.taxDefinitionId} is not in the source line`);
    }
  }
  const remainingTotal = subtractSame(source.total, before.total, "remaining credit");
  if (input.amount.compare(remainingTotal) > 0) {
    throw NoteError.overCredit(source.lineId, remainingTotal.toDecimal(), input.amount.toDecimal());
  }
  const remainingNet = requireRemaining(source.net, before.net, "net");
  const taxRemaining = source.taxes.map((tax) => {
    const known = beforeTaxes.get(tax.taxDefinitionId);
    if (known !== undefined) {
      requireSameTaxMetadata(known, tax);
    }
    const amount = requireRemaining(
      tax.amount,
      known?.amount ?? zeroMoney(currency),
      `tax ${tax.taxDefinitionId} amount`,
    );
    const base = requireRemaining(
      tax.base,
      known?.base ?? zeroMoney(currency),
      `tax ${tax.taxDefinitionId} base`,
    );
    return { tax, known, amount, base };
  });
  const weights: bigint[] = [];
  if (remainingNet.minorUnits > 0n) weights.push(remainingNet.minorUnits);
  for (const entry of taxRemaining) {
    if (entry.amount.minorUnits > 0n) weights.push(entry.amount.minorUnits);
  }
  if (weights.length === 0) {
    throw NoteError.overCredit(source.lineId, "0", input.amount.toDecimal());
  }
  const parts = input.amount.allocate(weights);
  let cursor = 0;
  const net = remainingNet.minorUnits > 0n ? takePart(parts, cursor++) : zeroMoney(currency);
  const deltaTaxes: SourceUsageTax[] = [];
  const cumulativeTaxes: SourceUsageTax[] = [];
  for (const entry of taxRemaining) {
    const amountDelta =
      entry.amount.minorUnits > 0n ? takePart(parts, cursor++) : zeroMoney(currency);
    const baseDelta = proportionalShare(entry.base, entry.amount, amountDelta);
    deltaTaxes.push(taxSnapshot(entry.tax, baseDelta, amountDelta));
    const knownBase = entry.known?.base ?? zeroMoney(currency);
    const knownAmount = entry.known?.amount ?? zeroMoney(currency);
    cumulativeTaxes.push(
      taxSnapshot(
        entry.tax,
        addMoney(knownBase, baseDelta, "cumulative tax base"),
        addMoney(knownAmount, amountDelta, "cumulative tax amount"),
      ),
    );
  }
  const line = new NoteLine({
    invoiceLineId: source.lineId,
    sourceLineTotal: source.total,
    amount: input.amount,
    net,
    taxes: deltaTaxes,
    snapshot: source.snapshot,
  });
  const credited: NoteCreditState = Object.freeze({
    net: addMoney(before.net, net, "credited net"),
    taxes: Object.freeze(cumulativeTaxes),
    total: addMoney(before.total, input.amount, "credited total"),
  });
  return { line, credited };
}

function allocateDebit(
  input: NoteAllocationInput,
  source: InvoiceLine,
  currency: Money["currency"],
): NoteAllocationResult {
  const weights: bigint[] = [];
  const netWeight = source.net.minorUnits > 0n ? source.net.minorUnits : 0n;
  if (netWeight > 0n) weights.push(netWeight);
  for (const tax of source.taxes) {
    if (tax.amount.minorUnits > 0n) weights.push(tax.amount.minorUnits);
  }
  if (weights.length === 0) {
    throw NoteError.invalidLine("source line has no amount to allocate a debit note");
  }
  const parts = input.amount.allocate(weights);
  let cursor = 0;
  const net = netWeight > 0n ? takePart(parts, cursor++) : zeroMoney(currency);
  const taxes = source.taxes.map((tax) => {
    const amountDelta =
      tax.amount.minorUnits > 0n ? takePart(parts, cursor++) : zeroMoney(currency);
    const baseDelta = proportionalShare(tax.base, tax.amount, amountDelta);
    return taxSnapshot(tax, baseDelta, amountDelta);
  });
  const line = new NoteLine({
    invoiceLineId: source.lineId,
    sourceLineTotal: source.total,
    amount: input.amount,
    net,
    taxes,
    snapshot: source.snapshot,
  });
  return { line, credited: null };
}

function takePart(parts: readonly Money[], index: number): Money {
  const part = parts[index];
  if (part === undefined) {
    throw NoteError.invalidLine("allocation returned fewer parts than components");
  }
  return part;
}

function taxSnapshot(source: SourceUsageTax, base: Money, amount: Money): SourceUsageTax {
  return Object.freeze({
    status: source.status,
    taxDefinitionId: source.taxDefinitionId,
    code: source.code,
    name: source.name,
    rate: source.rate,
    purchaseTreatment: source.purchaseTreatment,
    base,
    amount,
  });
}

function proportionalShare(total: Money, totalWeight: Money, partWeight: Money): Money {
  if (total.minorUnits <= 0n || totalWeight.minorUnits <= 0n || partWeight.minorUnits <= 0n) {
    return zeroMoney(total.currency);
  }
  if (partWeight.minorUnits === totalWeight.minorUnits) {
    return total;
  }
  if (partWeight.minorUnits < totalWeight.minorUnits) {
    const parts = total.allocate([
      partWeight.minorUnits,
      totalWeight.minorUnits - partWeight.minorUnits,
    ]);
    return takePart(parts, 0);
  }
  const ratio = Decimal.fromDecimal(partWeight.toDecimal()).divide(
    Decimal.fromDecimal(totalWeight.toDecimal()),
    12,
  );
  return total.multiply(ratio);
}

function requireStateCurrency(state: NoteCreditState, currency: Money["currency"]): void {
  for (const value of [
    state.net,
    state.total,
    ...state.taxes.flatMap((tax) => [tax.base, tax.amount]),
  ]) {
    if (!value.currency.equals(currency)) {
      throw NoteError.invalidAmount("credit state must use the invoice currency");
    }
  }
  requireNonNegative(state.net, "credited net");
  requireNonNegative(state.total, "credited total");
}

function requireRemaining(source: Money, consumed: Money, field: string): Money {
  if (consumed.minorUnits > source.minorUnits) {
    throw NoteError.invalidLine(`${field} consumed exceeds the source line`);
  }
  const remaining = source.minorUnits - consumed.minorUnits;
  requireNonNegative(Money.fromMinorUnits(remaining, source.currency), field);
  return Money.fromMinorUnits(remaining, source.currency);
}

function subtractSame(left: Money, right: Money, field: string): Money {
  if (!left.currency.equals(right.currency)) {
    throw NoteError.invalidAmount(`mixed currencies in ${field}`);
  }
  if (right.minorUnits > left.minorUnits) {
    throw NoteError.invalidLine(`${field} exceeds the source line`);
  }
  return Money.fromMinorUnits(left.minorUnits - right.minorUnits, left.currency);
}

function requireSameTaxMetadata(known: SourceUsageTax, source: SourceUsageTax): void {
  if (
    known.status !== source.status ||
    !known.rate.equals(source.rate) ||
    known.code !== source.code ||
    known.name !== source.name ||
    known.purchaseTreatment !== source.purchaseTreatment
  ) {
    throw NoteError.invalidLine(`credited tax ${source.taxDefinitionId} metadata changed`);
  }
}
