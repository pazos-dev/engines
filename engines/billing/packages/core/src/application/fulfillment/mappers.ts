import type {
  Delivery,
  DeliveryLine,
  GoodsReceipt,
  GoodsReceiptLine,
  Return,
  ReturnLine,
} from "../../domain/fulfillment/index.js";
import type { DeliveryDto, GoodsReceiptDto, ReturnDto } from "./dto.js";

export function toDeliveryDto(delivery: Delivery): DeliveryDto {
  return Object.freeze({
    id: delivery.id,
    saleId: delivery.saleId,
    occurredAt: delivery.occurredAt === null ? null : new Date(delivery.occurredAt.getTime()),
    lines: Object.freeze(
      delivery.lines.map((line) =>
        Object.freeze({
          saleLineId: line.saleLineId,
          kind: requireDeliveryKind(line),
          quantity: line.quantity,
          warehouseId: line.warehouseId,
          lots:
            line.lots === null
              ? null
              : Object.freeze(
                  line.lots.map((lot) =>
                    Object.freeze({ lotId: lot.lotId, quantity: lot.quantity }),
                  ),
                ),
          unitIds: line.unitIds === null ? null : Object.freeze([...line.unitIds]),
        }),
      ),
    ),
  });
}

export function sameDeliveryContent(left: Delivery, right: Delivery): boolean {
  if (
    left.id !== right.id ||
    left.saleId !== right.saleId ||
    left.lines.length !== right.lines.length
  ) {
    return false;
  }
  const leftLines = [...left.lines].toSorted((a, b) =>
    a.saleLineId < b.saleLineId ? -1 : a.saleLineId > b.saleLineId ? 1 : 0,
  );
  const rightLines = [...right.lines].toSorted((a, b) =>
    a.saleLineId < b.saleLineId ? -1 : a.saleLineId > b.saleLineId ? 1 : 0,
  );
  return leftLines.every((line, index) => {
    const other = rightLines[index];
    return other !== undefined && sameLine(line, other);
  });
}

function requireDeliveryKind(line: DeliveryLine): NonNullable<DeliveryLine["kind"]> {
  if (line.kind === null) {
    throw new Error("invariant: delivery line kind is missing");
  }
  return line.kind;
}

function sameLine(left: DeliveryLine, right: DeliveryLine): boolean {
  if (
    left.saleLineId !== right.saleLineId ||
    left.warehouseId !== right.warehouseId ||
    (left.kind !== null && right.kind !== null && left.kind !== right.kind) ||
    !sameUnitIds(left.unitIds, right.unitIds) ||
    !left.quantity.equals(right.quantity)
  ) {
    return false;
  }
  if (left.lots === null || right.lots === null) {
    return left.lots === right.lots;
  }
  if (left.lots.length !== right.lots.length) return false;
  const leftLots = [...left.lots].toSorted((a, b) =>
    a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0,
  );
  const rightLots = [...right.lots].toSorted((a, b) =>
    a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0,
  );
  return leftLots.every((lot, index) => {
    const other = rightLots[index];
    return other !== undefined && lot.lotId === other.lotId && lot.quantity.equals(other.quantity);
  });
}

export function toGoodsReceiptDto(receipt: GoodsReceipt): GoodsReceiptDto {
  return Object.freeze({
    id: receipt.id,
    purchaseId: receipt.purchaseId,
    invoiceId: receipt.invoiceId,
    occurredAt: receipt.occurredAt === null ? null : new Date(receipt.occurredAt.getTime()),
    lines: Object.freeze(
      receipt.lines.map((line) =>
        Object.freeze({
          purchaseLineId: line.purchaseLineId,
          quantity: line.quantity,
          warehouseId: line.warehouseId,
          lots:
            line.lots === null
              ? null
              : Object.freeze(
                  line.lots.map((lot) =>
                    Object.freeze({ lotId: lot.lotId, quantity: lot.quantity }),
                  ),
                ),
          unitIds: line.unitIds === null ? null : Object.freeze([...line.unitIds]),
        }),
      ),
    ),
  });
}

export function sameGoodsReceiptContent(left: GoodsReceipt, right: GoodsReceipt): boolean {
  if (
    left.id !== right.id ||
    left.purchaseId !== right.purchaseId ||
    left.invoiceId !== right.invoiceId ||
    !sameOccurredAt(left.occurredAt, right.occurredAt) ||
    left.lines.length !== right.lines.length
  ) {
    return false;
  }
  const leftLines = [...left.lines].toSorted((a, b) =>
    a.purchaseLineId < b.purchaseLineId ? -1 : a.purchaseLineId > b.purchaseLineId ? 1 : 0,
  );
  const rightLines = [...right.lines].toSorted((a, b) =>
    a.purchaseLineId < b.purchaseLineId ? -1 : a.purchaseLineId > b.purchaseLineId ? 1 : 0,
  );
  return leftLines.every((line, index) => {
    const other = rightLines[index];
    return other !== undefined && sameGoodsReceiptLine(line, other);
  });
}

function sameOccurredAt(left: Date | null, right: Date | null): boolean {
  if (left === null || right === null) return left === right;
  return left.getTime() === right.getTime();
}

function sameGoodsReceiptLine(left: GoodsReceiptLine, right: GoodsReceiptLine): boolean {
  if (
    left.purchaseLineId !== right.purchaseLineId ||
    left.warehouseId !== right.warehouseId ||
    !sameUnitIds(left.unitIds, right.unitIds) ||
    !left.quantity.equals(right.quantity)
  ) {
    return false;
  }
  if (left.lots === null || right.lots === null) {
    return left.lots === right.lots;
  }
  if (left.lots.length !== right.lots.length) return false;
  const leftLots = [...left.lots].toSorted((a, b) =>
    a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0,
  );
  const rightLots = [...right.lots].toSorted((a, b) =>
    a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0,
  );
  return leftLots.every((lot, index) => {
    const other = rightLots[index];
    return other !== undefined && lot.lotId === other.lotId && lot.quantity.equals(other.quantity);
  });
}

export function toReturnDto(entry: Return): ReturnDto {
  return Object.freeze({
    id: entry.id,
    direction: entry.direction,
    saleId: entry.saleId,
    purchaseId: entry.purchaseId,
    reason: entry.reason,
    actorId: entry.actorId,
    occurredAt: entry.occurredAt === null ? null : new Date(entry.occurredAt.getTime()),
    lines: Object.freeze(
      entry.lines.map((line) =>
        Object.freeze({
          sourceLineId: line.sourceLineId,
          quantity: line.quantity,
          warehouseId: line.warehouseId,
          lots:
            line.lots === null
              ? null
              : Object.freeze(
                  line.lots.map((lot) =>
                    Object.freeze({ lotId: lot.lotId, quantity: lot.quantity }),
                  ),
                ),
          destination: line.destination,
          unitIds: line.unitIds === null ? null : Object.freeze([...line.unitIds]),
        }),
      ),
    ),
  });
}

export function sameReturnContent(left: Return, right: Return): boolean {
  if (
    left.id !== right.id ||
    left.direction !== right.direction ||
    left.saleId !== right.saleId ||
    left.purchaseId !== right.purchaseId ||
    left.reason !== right.reason ||
    left.actorId !== right.actorId ||
    !sameOccurredAt(left.occurredAt, right.occurredAt) ||
    left.lines.length !== right.lines.length
  ) {
    return false;
  }
  const leftLines = [...left.lines].toSorted((a, b) =>
    a.sourceLineId < b.sourceLineId ? -1 : a.sourceLineId > b.sourceLineId ? 1 : 0,
  );
  const rightLines = [...right.lines].toSorted((a, b) =>
    a.sourceLineId < b.sourceLineId ? -1 : a.sourceLineId > b.sourceLineId ? 1 : 0,
  );
  return leftLines.every((line, index) => {
    const other = rightLines[index];
    return other !== undefined && sameReturnLine(line, other);
  });
}

function sameReturnLine(left: ReturnLine, right: ReturnLine): boolean {
  if (
    left.sourceLineId !== right.sourceLineId ||
    left.warehouseId !== right.warehouseId ||
    left.destination !== right.destination ||
    !sameUnitIds(left.unitIds, right.unitIds) ||
    !left.quantity.equals(right.quantity)
  ) {
    return false;
  }
  if (left.lots === null || right.lots === null) {
    return left.lots === right.lots;
  }
  if (left.lots.length !== right.lots.length) return false;
  const leftLots = [...left.lots].toSorted((a, b) =>
    a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0,
  );
  const rightLots = [...right.lots].toSorted((a, b) =>
    a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0,
  );
  return leftLots.every((lot, index) => {
    const other = rightLots[index];
    return other !== undefined && lot.lotId === other.lotId && lot.quantity.equals(other.quantity);
  });
}

function sameUnitIds(left: readonly string[] | null, right: readonly string[] | null): boolean {
  if (left === null || right === null) return left === right;
  if (left.length !== right.length) return false;
  const leftSorted = [...left].toSorted();
  const rightSorted = [...right].toSorted();
  return leftSorted.every((unitId, index) => unitId === rightSorted[index]);
}
