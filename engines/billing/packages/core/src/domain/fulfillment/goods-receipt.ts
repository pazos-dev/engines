import { FulfillmentError } from "./errors.js";
import { GoodsReceiptLine } from "./goods-receipt-line.js";
import { FulfillmentRules } from "./rules.js";

export interface GoodsReceiptProps {
  readonly id: string;
  readonly purchaseId: string;
  readonly invoiceId?: string | null | undefined;
  readonly lines: readonly GoodsReceiptLine[];
  readonly occurredAt?: Date | null | undefined;
}

/** Hecho de recepcion fisica de una compra confirmada; inmutable y con lineas hacia PurchaseLine. */
export class GoodsReceipt {
  readonly id: string;
  readonly purchaseId: string;
  readonly invoiceId: string | null;
  readonly lines: readonly GoodsReceiptLine[];
  readonly occurredAt: Date | null;

  constructor(props: GoodsReceiptProps) {
    if (typeof props !== "object" || props === null) {
      throw FulfillmentError.invalidGoodsReceiptId();
    }
    this.id = FulfillmentRules.text(props.id, FulfillmentError.invalidGoodsReceiptId);
    this.purchaseId = FulfillmentRules.text(props.purchaseId, FulfillmentError.invalidPurchaseId);
    this.invoiceId = parseInvoiceId(props.invoiceId);
    if (!Array.isArray(props.lines) || props.lines.length === 0) {
      throw FulfillmentError.invalidGoodsReceiptLine("a goods receipt needs at least one line");
    }
    const seen = new Set<string>();
    for (const line of props.lines) {
      if (!(line instanceof GoodsReceiptLine)) {
        throw FulfillmentError.invalidGoodsReceiptLine("each line must be a GoodsReceiptLine");
      }
      if (seen.has(line.purchaseLineId)) {
        throw FulfillmentError.invalidGoodsReceiptLine(
          `duplicate purchase line ${line.purchaseLineId}`,
        );
      }
      seen.add(line.purchaseLineId);
    }
    this.lines = Object.freeze([...props.lines]);
    this.occurredAt = parseOccurredAt(props.occurredAt);
    Object.freeze(this);
  }
}

function parseOccurredAt(value: unknown): Date | null {
  if (value === undefined || value === null) return null;
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw FulfillmentError.invalidGoodsReceiptOccurredAt();
  }
  return new Date(value.getTime());
}

function parseInvoiceId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw FulfillmentError.invalidGoodsReceiptInvoiceId();
  }
  return value.trim();
}
