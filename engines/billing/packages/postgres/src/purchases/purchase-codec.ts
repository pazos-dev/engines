import {
  PurchaseCostComponent,
  type PurchaseCostBreakdown,
  type PurchaseCostComponent as PurchaseCostComponentType,
  type PurchaseCostComponentKind,
  type PurchaseCostTotals,
  type PurchaseLine,
  type PurchaseLineCost,
  type PurchaseLineInput,
  type PurchaseStatus,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import {
  asArray,
  asRecord,
  decodeLine,
  decodeMoney,
  encodeLine,
  encodeMoney,
  requireString,
} from "../sales/document-codec.js";

type JsonRecord = Record<string, unknown>;

export function decodePurchaseStatus(value: unknown): PurchaseStatus {
  if (value !== "draft" && value !== "confirmed" && value !== "closed" && value !== "cancelled") {
    throw BillingPostgresError.invalidStoredValue("purchase.status", "unsupported status");
  }
  return value;
}

export function encodePurchaseLine(line: PurchaseLine): JsonRecord {
  const base = encodeLine(line);
  return line.chargeKind === null ? base : { ...base, chargeKind: line.chargeKind };
}

export function decodePurchaseLine(value: unknown): PurchaseLineInput {
  const base = decodeLine(value);
  const record = asRecord(value, "purchaseLine");
  const rawKind = record.chargeKind;
  if (rawKind === undefined || rawKind === null) {
    return base;
  }
  if (typeof rawKind !== "string") {
    throw BillingPostgresError.invalidStoredValue(
      "purchaseLine.chargeKind",
      "expected a string or null",
    );
  }
  return { ...base, chargeKind: rawKind as PurchaseCostComponentKind };
}

export function encodeCostComponent(component: PurchaseCostComponentType): JsonRecord {
  return {
    kind: component.kind,
    description: component.description,
    amount: encodeMoney(component.amount),
    lineId: component.lineId,
  };
}

export function decodeCostComponent(value: unknown): PurchaseCostComponent {
  const record = asRecord(value, "costComponent");
  const kind = requireString(record.kind, "costComponent.kind") as PurchaseCostComponentKind;
  return new PurchaseCostComponent({
    kind,
    description:
      record.description === null || record.description === undefined
        ? null
        : requireString(record.description, "costComponent.description"),
    amount: decodeMoney(record.amount),
    lineId:
      record.lineId === null || record.lineId === undefined
        ? null
        : requireString(record.lineId, "costComponent.lineId"),
  });
}

export function encodeCostBreakdown(breakdown: PurchaseCostBreakdown): JsonRecord {
  return {
    lines: breakdown.lines.map(encodeCostLine),
    totals: encodeCostTotals(breakdown.totals),
  };
}

export function decodeCostComponents(value: unknown): readonly PurchaseCostComponent[] {
  return asArray(value, "costComponents").map(decodeCostComponent);
}

function encodeCostLine(line: PurchaseLineCost): JsonRecord {
  return {
    lineId: line.lineId,
    net: encodeMoney(line.net),
    recoverableTaxes: encodeMoney(line.recoverableTaxes),
    nonRecoverableTaxes: encodeMoney(line.nonRecoverableTaxes),
    costComponents: encodeMoney(line.costComponents),
    cost: encodeMoney(line.cost),
  };
}

function encodeCostTotals(totals: PurchaseCostTotals): JsonRecord {
  return {
    net: encodeMoney(totals.net),
    recoverableTaxes: encodeMoney(totals.recoverableTaxes),
    nonRecoverableTaxes: encodeMoney(totals.nonRecoverableTaxes),
    costComponents: encodeMoney(totals.costComponents),
    cost: encodeMoney(totals.cost),
  };
}
