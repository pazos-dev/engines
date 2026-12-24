import { Decimal } from "@pazos-dev/money";
import type { Money } from "@pazos-dev/money";

import { InvoiceError } from "./invoice-errors.js";
import { InvoiceLineSnapshot } from "./invoice-line-snapshot.js";
import { addInvoiceMoney, zeroInvoiceMoney } from "./invoice-money.js";
import { sourceKeyOf, SourceLineUsage, type SourceUsageTax } from "./source-usage.js";

/** Imputacion de una linea de factura sobre una linea de venta o compra confirmada. */
export class InvoiceLineSource {
  readonly sourceType: SourceLineUsage["sourceType"];
  readonly sourceId: string;
  readonly sourceLineId: string;
  readonly currency: SourceLineUsage["currency"];
  readonly quantity: Decimal;
  readonly lineDiscount: Money;
  readonly globalDiscount: Money;
  readonly net: Money;
  readonly taxes: readonly SourceUsageTax[];
  readonly totalTax: Money;
  readonly total: Money;

  constructor(usage: SourceLineUsage) {
    if (!(usage instanceof SourceLineUsage)) {
      throw InvoiceError.invalidLine("invoice line source needs a SourceLineUsage allocation");
    }
    this.sourceType = usage.sourceType;
    this.sourceId = usage.sourceId;
    this.sourceLineId = usage.sourceLineId;
    this.currency = usage.currency;
    this.quantity = usage.quantity;
    this.lineDiscount = usage.lineDiscount;
    this.globalDiscount = usage.globalDiscount;
    this.net = usage.net;
    this.taxes = usage.taxes;
    this.totalTax = usage.totalTax;
    this.total = usage.total;
    Object.freeze(this);
  }
}

export interface InvoiceLineProps {
  readonly lineId: string;
  readonly snapshot: InvoiceLineSnapshot;
  readonly sources: readonly InvoiceLineSource[];
}

/** Linea de factura inmutable con snapshot de origen y fuentes N:M imputadas. */
export class InvoiceLine {
  readonly lineId: string;
  readonly snapshot: InvoiceLineSnapshot;
  readonly sources: readonly InvoiceLineSource[];
  readonly quantity: Decimal;
  readonly lineDiscount: Money;
  readonly globalDiscount: Money;
  readonly net: Money;
  readonly taxes: readonly SourceUsageTax[];
  readonly totalTax: Money;
  readonly total: Money;

  constructor(props: InvoiceLineProps) {
    if (typeof props !== "object" || props === null) {
      throw InvoiceError.invalidLine("line props must be an object");
    }
    if (typeof props.lineId !== "string" || props.lineId.trim() === "") {
      throw InvoiceError.invalidLineId("lineId must be a non-empty string");
    }
    this.lineId = props.lineId.trim();
    if (!(props.snapshot instanceof InvoiceLineSnapshot)) {
      throw InvoiceError.invalidLine("snapshot must be an InvoiceLineSnapshot");
    }
    this.snapshot = props.snapshot;
    if (!Array.isArray(props.sources) || props.sources.length === 0) {
      throw InvoiceError.invalidLine("an invoice line needs at least one source allocation");
    }
    const currency = this.snapshot.price.applied.currency;
    const seen = new Set<string>();
    for (const source of props.sources) {
      if (!(source instanceof InvoiceLineSource)) {
        throw InvoiceError.invalidLine("each source must be an InvoiceLineSource");
      }
      if (!source.currency.equals(currency)) {
        throw InvoiceError.invalidLine("source currency must match the line price snapshot");
      }
      const key = sourceKeyOf(source);
      if (seen.has(key)) {
        throw InvoiceError.duplicateLineSource(this.lineId, key);
      }
      seen.add(key);
    }
    this.sources = Object.freeze([...props.sources]);

    let quantity = Decimal.fromDecimal("0");
    let lineDiscount = zeroInvoiceMoney(currency);
    let globalDiscount = zeroInvoiceMoney(currency);
    let net = zeroInvoiceMoney(currency);
    const byTax = new Map<string, { base: Money; amount: Money }>();
    const snapshotTaxes = this.snapshot.taxes.map((entry) => ({
      status: entry.status,
      definition: entry.definition,
    }));
    for (const tax of snapshotTaxes) {
      const id = tax.definition.taxDefinitionId;
      if (byTax.has(id)) {
        throw InvoiceError.invalidLine(`duplicate snapshot tax ${id}`);
      }
      byTax.set(id, { base: zeroInvoiceMoney(currency), amount: zeroInvoiceMoney(currency) });
    }
    for (const source of this.sources) {
      if (source.taxes.length !== snapshotTaxes.length) {
        throw InvoiceError.inconsistentSourceTax(
          this.lineId,
          source.taxes[0]?.taxDefinitionId ?? "unknown",
        );
      }
      for (const sourceTax of source.taxes) {
        const expected = snapshotTaxes.find(
          (entry) => entry.definition.taxDefinitionId === sourceTax.taxDefinitionId,
        );
        if (
          expected === undefined ||
          expected.status !== sourceTax.status ||
          !expected.definition.rate.equals(sourceTax.rate) ||
          expected.definition.code !== sourceTax.code ||
          expected.definition.name !== sourceTax.name ||
          expected.definition.purchaseTreatment !== sourceTax.purchaseTreatment
        ) {
          throw InvoiceError.inconsistentSourceTax(this.lineId, sourceTax.taxDefinitionId);
        }
        const current = byTax.get(sourceTax.taxDefinitionId);
        if (current === undefined) {
          throw InvoiceError.inconsistentSourceTax(this.lineId, sourceTax.taxDefinitionId);
        }
        byTax.set(sourceTax.taxDefinitionId, {
          base: addInvoiceMoney(current.base, sourceTax.base, "tax base"),
          amount: addInvoiceMoney(current.amount, sourceTax.amount, "tax amount"),
        });
      }
      quantity = quantity.add(source.quantity);
      lineDiscount = addInvoiceMoney(lineDiscount, source.lineDiscount, "lineDiscount");
      globalDiscount = addInvoiceMoney(globalDiscount, source.globalDiscount, "globalDiscount");
      net = addInvoiceMoney(net, source.net, "net");
    }

    const taxes: SourceUsageTax[] = snapshotTaxes.map((entry) => {
      const summed = byTax.get(entry.definition.taxDefinitionId);
      if (summed === undefined) {
        throw new Error("invariant: snapshot tax total is missing");
      }
      return Object.freeze({
        status: entry.status,
        taxDefinitionId: entry.definition.taxDefinitionId,
        code: entry.definition.code,
        name: entry.definition.name,
        rate: entry.definition.rate,
        purchaseTreatment: entry.definition.purchaseTreatment,
        base: summed.base,
        amount: summed.amount,
      });
    });
    this.quantity = quantity;
    this.lineDiscount = lineDiscount;
    this.globalDiscount = globalDiscount;
    this.net = net;
    this.taxes = Object.freeze(
      taxes.toSorted((left, right) =>
        left.taxDefinitionId < right.taxDefinitionId
          ? -1
          : left.taxDefinitionId > right.taxDefinitionId
            ? 1
            : 0,
      ),
    );
    let totalTax = zeroInvoiceMoney(currency);
    for (const tax of this.taxes) {
      totalTax = addInvoiceMoney(totalTax, tax.amount, "totalTax");
    }
    this.totalTax = totalTax;
    this.total = addInvoiceMoney(this.net, totalTax, "total");
    Object.freeze(this);
  }
}
