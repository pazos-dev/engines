import { Currency, Money } from "@pazos-dev/money";
import {
  ArticleId,
  CostEntry,
  CostEntryId,
  Quantity,
  SourceReference,
  WarehouseId,
} from "../../dist/index.js";

export const USD = Currency.create("USD", 2);
export const ARS = Currency.create("ARS", 2);

export function money(text, currency = USD) {
  return Money.fromDecimal(text, currency);
}

export function articleId(value = "article-1") {
  return ArticleId.from(value);
}

export function warehouseId(value = "warehouse-1") {
  return WarehouseId.from(value);
}

export function source(kind = "purchase", referenceId = "doc-1") {
  return SourceReference.create({ kind, referenceId });
}

export function costEntry(overrides = {}) {
  const functionalCurrency = overrides.functionalCurrency ?? USD;
  const documentCurrency = overrides.documentCurrency ?? functionalCurrency;
  const documentMoney =
    overrides.documentMoney ?? money(overrides.amount ?? "100.00", documentCurrency);
  const exchangeRate = overrides.exchangeRate;
  const quantity = overrides.quantity ?? Quantity.fromDecimal(overrides.quantityText ?? "1");
  return CostEntry.create({
    id: CostEntryId.from(overrides.id ?? "entry-1"),
    articleId: articleId(overrides.articleId ?? "article-1"),
    warehouseId: warehouseId(overrides.warehouseId ?? "warehouse-1"),
    source:
      overrides.source ??
      source(overrides.sourceKind ?? "purchase", overrides.referenceId ?? "doc-1"),
    quantity,
    documentMoney,
    functionalCurrency,
    ...(exchangeRate !== undefined ? { exchangeRate } : {}),
    occurredAt: overrides.occurredAt ?? "2026-01-01T00:00:00.000Z",
    recordedAt: overrides.recordedAt ?? "2026-01-01T00:00:00.000Z",
  });
}
