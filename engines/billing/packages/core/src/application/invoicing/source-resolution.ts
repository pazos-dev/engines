import type { Currency } from "@pazos-dev/money";

import {
  InvoiceError,
  type InvoiceSourceType,
  type SourceLineSnapshot,
} from "../../domain/index.js";
import type { Purchase, Sale } from "../../domain/index.js";
import type { PurchaseReader } from "../purchases/index.js";
import type { SaleReader } from "../sales/index.js";

export interface ResolvedSource {
  readonly snapshot: SourceLineSnapshot;
  readonly partyId: string;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
}

export async function resolveSource(
  sales: SaleReader,
  purchases: PurchaseReader,
  expectedSourceType: InvoiceSourceType,
  request: {
    readonly sourceType: InvoiceSourceType;
    readonly sourceId: string;
    readonly sourceLineId: string;
  },
): Promise<ResolvedSource> {
  if (request.sourceType !== "sale" && request.sourceType !== "purchase") {
    throw InvoiceError.invalidSourceType(request.sourceType);
  }
  if (request.sourceType !== expectedSourceType) {
    throw InvoiceError.sourceDirectionMismatch(
      `${expectedSourceType} invoice cannot source ${request.sourceType} ${request.sourceId}`,
    );
  }
  if (typeof request.sourceId !== "string" || request.sourceId.trim() === "") {
    throw InvoiceError.sourceNotFound(request.sourceType, String(request.sourceId));
  }
  if (typeof request.sourceLineId !== "string" || request.sourceLineId.trim() === "") {
    throw InvoiceError.sourceLineNotFound(
      request.sourceType,
      request.sourceId,
      String(request.sourceLineId),
    );
  }
  const sourceId = request.sourceId.trim();
  const sourceLineId = request.sourceLineId.trim();
  if (request.sourceType === "sale") {
    const sale = await sales.findById(sourceId);
    if (sale === null) {
      throw InvoiceError.sourceNotFound("sale", sourceId);
    }
    return snapshotFromDocument("sale", sale, sourceId, sourceLineId);
  }
  const purchase = await purchases.findById(sourceId);
  if (purchase === null) {
    throw InvoiceError.sourceNotFound("purchase", sourceId);
  }
  return snapshotFromDocument("purchase", purchase, sourceId, sourceLineId);
}

function snapshotFromDocument(
  sourceType: InvoiceSourceType,
  document: Sale | Purchase,
  sourceId: string,
  sourceLineId: string,
): ResolvedSource {
  if (document.status !== "confirmed") {
    throw InvoiceError.sourceNotConfirmed(sourceType, sourceId, document.status);
  }
  const index = document.lines.findIndex((line) => line.lineId === sourceLineId);
  const line = document.lines[index];
  const calcLine = document.calculation.lines[index];
  if (index < 0 || line === undefined || calcLine === undefined) {
    throw InvoiceError.sourceLineNotFound(sourceType, sourceId, sourceLineId);
  }
  if (calcLine.lineId !== line.lineId) {
    throw InvoiceError.invalidLine("source line and frozen calculation do not align");
  }
  const snapshot: SourceLineSnapshot = Object.freeze({
    sourceType,
    sourceId,
    sourceLineId: line.lineId,
    currency: document.currency,
    kind: line.kind,
    sellableId: line.sellableId,
    description: line.description,
    price: calcLine.price,
    lineDiscount: line.lineDiscount,
    taxes: line.taxes,
    stockEffect: line.stockEffect,
    calculation: calcLine,
  });
  return Object.freeze({
    snapshot,
    partyId: document.counterparty.partyId,
    currency: document.currency,
    pricesIncludeTaxes: document.pricesIncludeTaxes,
  });
}
