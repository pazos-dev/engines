import {
  InvoiceLineSnapshot,
  InvoiceLineSource,
  IssuerSnapshot,
  SourceLineUsage,
  SupplierVoucher,
} from "@pazos-dev/billing-core";
import type {
  InvoiceSourceType,
  SourceLineRef,
  SourceUsageTax,
  TaxApplicationStatus,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { decodeDecimal, encodeDecimal } from "../persistence/index.js";
import {
  asArray,
  asRecord,
  decodeCurrency,
  decodeDiscount,
  decodeMoney,
  encodeDiscount,
  encodeMoney,
  requireString,
} from "../sales/document-codec.js";
import { decodePrice, encodePrice } from "../sales/price-codec.js";
import { decodeStock, decodeTax, encodeStock, encodeTax } from "../sales/line-payload.js";

type JsonRecord = Record<string, unknown>;

export function encodeSupplierVoucher(voucher: SupplierVoucher): JsonRecord {
  return {
    typeCode: voucher.typeCode,
    series: voucher.series,
    number: voucher.number,
  };
}

export function decodeSupplierVoucher(value: unknown): SupplierVoucher | null {
  if (value === null || value === undefined) return null;
  const record = asRecord(value, "supplierVoucher");
  return new SupplierVoucher({
    typeCode: requireString(record.typeCode, "supplierVoucher.typeCode"),
    series: requireString(record.series, "supplierVoucher.series"),
    number: requireString(record.number, "supplierVoucher.number"),
  });
}

export function encodeIssuerSnapshot(snapshot: IssuerSnapshot): JsonRecord {
  return snapshot.value as JsonRecord;
}

export function decodeIssuerSnapshot(value: unknown): IssuerSnapshot {
  return new IssuerSnapshot(value);
}

export function encodeInvoiceLineSnapshot(snapshot: InvoiceLineSnapshot): JsonRecord {
  return {
    kind: snapshot.kind,
    sellableId: snapshot.sellableId,
    description: snapshot.description,
    price: encodePrice(snapshot.price),
    lineDiscount: snapshot.lineDiscount === null ? null : encodeDiscount(snapshot.lineDiscount),
    taxes: snapshot.taxes.map(encodeTax),
    stockEffect: snapshot.stockEffect === null ? null : encodeStock(snapshot.stockEffect),
  };
}

export function decodeInvoiceLineSnapshot(value: unknown): InvoiceLineSnapshot {
  const record = asRecord(value, "invoiceLineSnapshot");
  const lineDiscount =
    record.lineDiscount === null || record.lineDiscount === undefined
      ? null
      : decodeDiscount(record.lineDiscount);
  const stockEffect =
    record.stockEffect === null || record.stockEffect === undefined
      ? null
      : decodeStock(record.stockEffect);
  const taxes = asArray(record.taxes ?? [], "invoiceLineSnapshot.taxes").map(decodeTax);
  return new InvoiceLineSnapshot({
    kind: requireString(record.kind, "invoiceLineSnapshot.kind") as InvoiceLineSnapshot["kind"],
    sellableId:
      record.sellableId === null || record.sellableId === undefined
        ? null
        : requireString(record.sellableId, "invoiceLineSnapshot.sellableId"),
    description:
      record.description === null || record.description === undefined
        ? null
        : requireString(record.description, "invoiceLineSnapshot.description"),
    price: decodePrice(record.price),
    lineDiscount,
    taxes,
    stockEffect,
  });
}

export function encodeAllocation(usage: SourceLineUsage): JsonRecord {
  return {
    currency: usage.currency.toJSON(),
    quantity: encodeDecimal(usage.quantity),
    lineDiscount: encodeMoney(usage.lineDiscount),
    globalDiscount: encodeMoney(usage.globalDiscount),
    net: encodeMoney(usage.net),
    taxes: usage.taxes.map(encodeUsageTax),
  };
}

export function decodeAllocation(value: unknown, ref: SourceLineRef): SourceLineUsage {
  const record = asRecord(value, "invoiceLineSource.allocation");
  const currencyRecord = asRecord(record.currency, "allocation.currency");
  const currency = decodeCurrency(currencyRecord.code, currencyRecord.scale);
  const taxes = asArray(record.taxes ?? [], "allocation.taxes").map((entry) =>
    decodeUsageTax(entry),
  );
  return new SourceLineUsage({
    sourceType: ref.sourceType,
    sourceId: ref.sourceId,
    sourceLineId: ref.sourceLineId,
    currency,
    quantity: decodeDecimal(record.quantity),
    lineDiscount: decodeMoney(record.lineDiscount),
    globalDiscount: decodeMoney(record.globalDiscount),
    net: decodeMoney(record.net),
    taxes,
  });
}

export function decodeInvoiceLineSource(row: {
  readonly source_type: string;
  readonly source_id: string;
  readonly source_line_id: string;
  readonly allocation: unknown;
}): InvoiceLineSource {
  const sourceType = requireSourceType(row.source_type);
  const usage = decodeAllocation(row.allocation, {
    sourceType,
    sourceId: row.source_id,
    sourceLineId: row.source_line_id,
  });
  return new InvoiceLineSource(usage);
}

export function encodeUsageTaxes(taxes: readonly SourceUsageTax[]): JsonRecord[] {
  return taxes.map(encodeUsageTax);
}

export function encodeUsageTax(tax: SourceUsageTax): JsonRecord {
  return {
    status: tax.status,
    taxDefinitionId: tax.taxDefinitionId,
    code: tax.code,
    name: tax.name,
    rate: encodeDecimal(tax.rate),
    purchaseTreatment: tax.purchaseTreatment,
    base: encodeMoney(tax.base),
    amount: encodeMoney(tax.amount),
  };
}

export function decodeUsageTax(value: unknown): SourceUsageTax {
  const record = asRecord(value, "sourceUsageTax");
  if (record.status !== "taxed" && record.status !== "exempt" && record.status !== "notSubject") {
    throw BillingPostgresError.invalidStoredValue("sourceUsageTax.status", "unsupported status");
  }
  if (record.purchaseTreatment !== "credit" && record.purchaseTreatment !== "cost") {
    throw BillingPostgresError.invalidStoredValue(
      "sourceUsageTax.purchaseTreatment",
      "unsupported treatment",
    );
  }
  const status: TaxApplicationStatus = record.status;
  const purchaseTreatment = record.purchaseTreatment;
  const base = decodeMoney(record.base);
  const amount = decodeMoney(record.amount);
  return Object.freeze({
    status,
    taxDefinitionId: requireString(record.taxDefinitionId, "sourceUsageTax.taxDefinitionId"),
    code: requireString(record.code, "sourceUsageTax.code"),
    name: requireString(record.name, "sourceUsageTax.name"),
    rate: decodeDecimal(record.rate),
    purchaseTreatment,
    base,
    amount,
  });
}

export function requireSourceType(value: unknown): InvoiceSourceType {
  if (value !== "sale" && value !== "purchase") {
    throw BillingPostgresError.invalidStoredValue("source_type", "expected sale or purchase");
  }
  return value;
}
