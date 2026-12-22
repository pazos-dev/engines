import type { Delivery, DeliveryLine } from "../../domain/fulfillment/index.js";
import type { DeliveryDto } from "./dto.js";

export function toDeliveryDto(delivery: Delivery): DeliveryDto {
  return Object.freeze({
    id: delivery.id,
    saleId: delivery.saleId,
    occurredAt: delivery.occurredAt === null ? null : new Date(delivery.occurredAt.getTime()),
    lines: Object.freeze(
      delivery.lines.map((line) =>
        Object.freeze({
          saleLineId: line.saleLineId,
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

function sameLine(left: DeliveryLine, right: DeliveryLine): boolean {
  if (
    left.saleLineId !== right.saleLineId ||
    left.warehouseId !== right.warehouseId ||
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
