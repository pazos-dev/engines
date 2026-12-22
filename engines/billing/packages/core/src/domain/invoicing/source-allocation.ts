import { Decimal, Money } from "@pazos-dev/money";

import { InvoiceError } from "./invoice-errors.js";
import { addInvoiceMoney, zeroInvoiceMoney } from "./invoice-money.js";
import {
  requireSourceType,
  requireUsageText,
  sourceKeyOf,
  SourceLineUsage,
  type SourceLineSnapshot,
  type SourceUsageTax,
} from "./source-usage.js";

const MAX_BIGINT = 9_223_372_036_854_775_807n;

/** Contrato de imputacion secuencial del remanente congelado de una linea de origen. */
export class SourceUsageAllocator {
  private constructor() {}

  static allocate(
    source: SourceLineSnapshot,
    consumed: SourceLineUsage,
    quantity: Decimal,
  ): SourceLineUsage {
    validateSource(source);
    validateUsageMatchesSource(consumed, source);
    if (!(quantity instanceof Decimal) || quantity.compare(ZERO_DECIMAL) <= 0) {
      throw InvoiceError.invalidQuantity("quantity must be a positive Decimal");
    }
    const sourceLine = source.calculation;
    const sourceKey = sourceKeyOf(source);
    const remainingBefore = sourceLine.quantity.subtract(consumed.quantity);
    if (remainingBefore.compare(ZERO_DECIMAL) <= 0 || quantity.compare(remainingBefore) > 0) {
      throw InvoiceError.sourceQuantityExceeded(
        sourceKey,
        quantity.toDecimal(),
        remainingBefore.compare(ZERO_DECIMAL) < 0 ? "0" : remainingBefore.toDecimal(),
      );
    }
    const remainingAfter = remainingBefore.subtract(quantity);
    const exhaustive = remainingAfter.compare(ZERO_DECIMAL) === 0;
    const weights = exhaustive ? null : allocationWeights(quantity, remainingAfter);
    const currency = source.currency;

    const take = (remaining: Money, component: string): Money => {
      if (!remaining.currency.equals(currency)) {
        throw InvoiceError.invalidUsage(`source ${component} uses another currency`);
      }
      if (remaining.minorUnits < 0n || remaining.minorUnits > MAX_BIGINT) {
        throw InvoiceError.invalidUsage(`source ${component} is out of range`);
      }
      if (remaining.minorUnits === 0n) {
        return zeroInvoiceMoney(currency);
      }
      if (exhaustive) {
        return Money.fromMinorUnits(remaining.minorUnits, currency);
      }
      if (weights === null) {
        throw InvoiceError.invalidAllocation("missing weights for partial imputation");
      }
      const parts = remaining.allocate(weights);
      const part = parts[0];
      if (part === undefined) {
        throw InvoiceError.invalidAllocation(
          "allocation returned no part for the imputed quantity",
        );
      }
      return part;
    };

    const lineDiscount = take(
      remainingMoney(sourceLine.lineDiscount, consumed.lineDiscount, sourceKey, "lineDiscount"),
      "lineDiscount",
    );
    const globalDiscount = take(
      remainingMoney(
        sourceLine.globalDiscount,
        consumed.globalDiscount,
        sourceKey,
        "globalDiscount",
      ),
      "globalDiscount",
    );
    const net = take(remainingMoney(sourceLine.net, consumed.net, sourceKey, "net"), "net");

    const consumedTaxes = new Map(consumed.taxes.map((entry) => [entry.taxDefinitionId, entry]));
    for (const id of consumedTaxes.keys()) {
      if (!sourceLine.taxes.some((entry) => entry.taxDefinitionId === id)) {
        throw InvoiceError.invalidUsage(`tax ${id} is not part of source ${sourceKey}`);
      }
    }
    const taxes: SourceUsageTax[] = sourceLine.taxes.map((tax) => {
      const used = consumedTaxes.get(tax.taxDefinitionId);
      if (used !== undefined) {
        if (
          used.status !== tax.status ||
          !used.rate.equals(tax.rate) ||
          used.code !== tax.code ||
          used.name !== tax.name ||
          used.purchaseTreatment !== tax.purchaseTreatment
        ) {
          throw InvoiceError.invalidUsage(
            `tax ${tax.taxDefinitionId} metadata does not match source ${sourceKey}`,
          );
        }
      }
      const consumedBase = used?.base ?? zeroInvoiceMoney(currency);
      const consumedAmount = used?.amount ?? zeroInvoiceMoney(currency);
      const base = take(
        remainingMoney(tax.base, consumedBase, sourceKey, `tax ${tax.taxDefinitionId} base`),
        `tax ${tax.taxDefinitionId} base`,
      );
      const amount = take(
        remainingMoney(tax.amount, consumedAmount, sourceKey, `tax ${tax.taxDefinitionId} amount`),
        `tax ${tax.taxDefinitionId} amount`,
      );
      return Object.freeze({
        status: tax.status,
        taxDefinitionId: tax.taxDefinitionId,
        code: tax.code,
        name: tax.name,
        rate: tax.rate,
        purchaseTreatment: tax.purchaseTreatment,
        base,
        amount,
      });
    });

    return new SourceLineUsage({
      sourceType: source.sourceType,
      sourceId: source.sourceId,
      sourceLineId: source.sourceLineId,
      currency,
      quantity,
      lineDiscount,
      globalDiscount,
      net,
      taxes,
    });
  }

  static apply(consumed: SourceLineUsage, allocation: SourceLineUsage): SourceLineUsage {
    if (
      consumed.sourceType !== allocation.sourceType ||
      consumed.sourceId !== allocation.sourceId ||
      consumed.sourceLineId !== allocation.sourceLineId
    ) {
      throw InvoiceError.invalidUsage("consumed and allocation reference different source lines");
    }
    if (!consumed.currency.equals(allocation.currency)) {
      throw InvoiceError.invalidUsage("consumed and allocation use different currencies");
    }
    const merged = new Map(consumed.taxes.map((entry) => [entry.taxDefinitionId, entry]));
    for (const tax of allocation.taxes) {
      const known = merged.get(tax.taxDefinitionId);
      if (known === undefined) {
        merged.set(tax.taxDefinitionId, tax);
        continue;
      }
      if (
        known.status !== tax.status ||
        !known.rate.equals(tax.rate) ||
        known.code !== tax.code ||
        known.name !== tax.name ||
        known.purchaseTreatment !== tax.purchaseTreatment
      ) {
        throw InvoiceError.invalidUsage(`tax ${tax.taxDefinitionId} metadata changed`);
      }
      merged.set(
        tax.taxDefinitionId,
        Object.freeze({
          status: known.status,
          taxDefinitionId: known.taxDefinitionId,
          code: known.code,
          name: known.name,
          rate: known.rate,
          purchaseTreatment: known.purchaseTreatment,
          base: addInvoiceMoney(known.base, tax.base, "tax base"),
          amount: addInvoiceMoney(known.amount, tax.amount, "tax amount"),
        }),
      );
    }
    return new SourceLineUsage({
      sourceType: consumed.sourceType,
      sourceId: consumed.sourceId,
      sourceLineId: consumed.sourceLineId,
      currency: consumed.currency,
      quantity: consumed.quantity.add(allocation.quantity),
      lineDiscount: addInvoiceMoney(consumed.lineDiscount, allocation.lineDiscount, "lineDiscount"),
      globalDiscount: addInvoiceMoney(
        consumed.globalDiscount,
        allocation.globalDiscount,
        "globalDiscount",
      ),
      net: addInvoiceMoney(consumed.net, allocation.net, "net"),
      taxes: [...merged.values()],
    });
  }
}

const ZERO_DECIMAL = Decimal.fromDecimal("0");

function remainingMoney(
  source: Money,
  consumed: Money,
  sourceKey: string,
  component: string,
): Money {
  if (!source.currency.equals(consumed.currency)) {
    throw InvoiceError.invalidUsage("consumed currency differs from source currency");
  }
  if (consumed.minorUnits > source.minorUnits) {
    throw InvoiceError.sourceAmountExceeded(sourceKey, component);
  }
  return Money.fromMinorUnits(source.minorUnits - consumed.minorUnits, source.currency);
}

function allocationWeights(quantity: Decimal, remainingAfter: Decimal): readonly bigint[] {
  const scale = Math.max(quantity.scale, remainingAfter.scale);
  const first = quantity.coefficient * 10n ** BigInt(scale - quantity.scale);
  const second = remainingAfter.coefficient * 10n ** BigInt(scale - remainingAfter.scale);
  if (first <= 0n || second <= 0n) {
    throw InvoiceError.invalidAllocation("partial allocation weights must be positive");
  }
  return [first, second];
}

function validateSource(source: SourceLineSnapshot): void {
  if (typeof source !== "object" || source === null) {
    throw InvoiceError.invalidLine("source snapshot must be an object");
  }
  requireSourceType(source.sourceType);
  requireUsageText(source.sourceId, "sourceId");
  requireUsageText(source.sourceLineId, "sourceLineId");
  if (!(source.calculation instanceof Object)) {
    throw InvoiceError.invalidLine("source calculation is missing");
  }
}

function validateUsageMatchesSource(usage: SourceLineUsage, source: SourceLineSnapshot): void {
  if (
    usage.sourceType !== source.sourceType ||
    usage.sourceId !== source.sourceId ||
    usage.sourceLineId !== source.sourceLineId
  ) {
    throw InvoiceError.invalidUsage("consumption references another source line");
  }
  if (!usage.currency.equals(source.currency)) {
    throw InvoiceError.invalidUsage("consumption uses another currency");
  }
}
