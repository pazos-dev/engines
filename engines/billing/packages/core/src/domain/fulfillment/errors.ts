import type { ReturnDirection } from "./return.js";
import { DomainError } from "../shared/index.js";

/** Errores del cumplimiento fisico de ventas y de sus lineas de entrega. */
export class FulfillmentError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidSaleId(): FulfillmentError {
    return new FulfillmentError(
      "fulfillment saleId must be a non-empty string",
      "InvalidFulfillmentSaleIdError",
    );
  }

  static invalidDeliveryId(): FulfillmentError {
    return new FulfillmentError("delivery id must be a non-empty string", "InvalidDeliveryIdError");
  }

  static invalidPurchaseId(): FulfillmentError {
    return new FulfillmentError(
      "fulfillment purchaseId must be a non-empty string",
      "InvalidFulfillmentPurchaseIdError",
    );
  }

  static invalidGoodsReceiptId(): FulfillmentError {
    return new FulfillmentError(
      "goods receipt id must be a non-empty string",
      "InvalidGoodsReceiptIdError",
    );
  }

  static invalidGoodsReceiptLine(detail: string): FulfillmentError {
    return new FulfillmentError(
      `invalid goods receipt line: ${detail}`,
      "InvalidGoodsReceiptLineError",
    );
  }

  static invalidGoodsReceiptQuantity(detail: string): FulfillmentError {
    return new FulfillmentError(
      `goods receipt quantity must be a positive integer: ${detail}`,
      "InvalidGoodsReceiptQuantityError",
    );
  }

  static invalidGoodsReceiptLots(detail: string): FulfillmentError {
    return new FulfillmentError(
      `invalid goods receipt lots: ${detail}`,
      "InvalidGoodsReceiptLotsError",
    );
  }

  static invalidGoodsReceiptOccurredAt(): FulfillmentError {
    return new FulfillmentError(
      "goods receipt occurredAt must be a valid Date when present",
      "InvalidGoodsReceiptOccurredAtError",
    );
  }

  static invalidGoodsReceiptInvoiceId(): FulfillmentError {
    return new FulfillmentError(
      "goods receipt invoiceId must be a non-empty string when present",
      "InvalidGoodsReceiptInvoiceIdError",
    );
  }

  static invalidGoodsReceiptFilter(detail: string): FulfillmentError {
    return new FulfillmentError(
      `invalid goods receipt filter: ${detail}`,
      "InvalidGoodsReceiptFilterError",
    );
  }

  static invalidLine(detail: string): FulfillmentError {
    return new FulfillmentError(`invalid delivery line: ${detail}`, "InvalidDeliveryLineError");
  }

  static invalidQuantity(detail: string): FulfillmentError {
    return new FulfillmentError(
      `delivery quantity must be a positive integer: ${detail}`,
      "InvalidDeliveryQuantityError",
    );
  }

  static invalidLots(detail: string): FulfillmentError {
    return new FulfillmentError(`invalid delivery lots: ${detail}`, "InvalidDeliveryLotsError");
  }

  static invalidOccurredAt(): FulfillmentError {
    return new FulfillmentError(
      "delivery occurredAt must be a valid Date when present",
      "InvalidDeliveryOccurredAtError",
    );
  }

  static invalidStockPolicy(value: unknown): FulfillmentError {
    return new FulfillmentError(
      `stockPolicy must be reserve or backorder, received ${String(value)}`,
      "InvalidStockPolicyError",
    );
  }

  static invalidExpiresAt(): FulfillmentError {
    return new FulfillmentError(
      "stock reservation expiresAt must be a valid Date when present",
      "InvalidStockExpiresAtError",
    );
  }

  static invalidIdempotencyKey(): FulfillmentError {
    return new FulfillmentError(
      "fulfillment idempotencyKey must be a non-empty string",
      "InvalidFulfillmentIdempotencyKeyError",
    );
  }

  static invalidFilter(detail: string): FulfillmentError {
    return new FulfillmentError(`invalid delivery filter: ${detail}`, "InvalidDeliveryFilterError");
  }

  static saleNotConfirmed(saleId: string, status: string): FulfillmentError {
    return new FulfillmentError(
      `sale ${saleId} must be confirmed to fulfill it, not ${status}`,
      "SaleNotConfirmedError",
    );
  }

  static purchaseNotConfirmed(purchaseId: string, status: string): FulfillmentError {
    return new FulfillmentError(
      `purchase ${purchaseId} must be confirmed to receive goods, not ${status}`,
      "PurchaseNotConfirmedError",
    );
  }

  static goodsReceiptPurchaseLineNotFound(
    purchaseId: string,
    purchaseLineId: string,
  ): FulfillmentError {
    return new FulfillmentError(
      `purchase ${purchaseId} has no line ${purchaseLineId} to receive`,
      "GoodsReceiptPurchaseLineNotFoundError",
    );
  }

  static goodsReceiptLineNotStockAffecting(
    purchaseId: string,
    purchaseLineId: string,
  ): FulfillmentError {
    return new FulfillmentError(
      `purchase line ${purchaseId}/${purchaseLineId} does not affect stock and cannot be received`,
      "GoodsReceiptLineNotStockAffectingError",
    );
  }

  static goodsReceiptWarehouseMismatch(
    purchaseId: string,
    purchaseLineId: string,
    expected: string,
    actual: string,
  ): FulfillmentError {
    return new FulfillmentError(
      `purchase line ${purchaseId}/${purchaseLineId} belongs to warehouse ${expected}, not ${actual}`,
      "GoodsReceiptWarehouseMismatchError",
    );
  }

  static overReceipt(
    purchaseId: string,
    purchaseLineId: string,
    remaining: string,
    requested: string,
  ): FulfillmentError {
    return new FulfillmentError(
      `purchase line ${purchaseId}/${purchaseLineId} has ${remaining} pending units, cannot receive ${requested}`,
      "OverReceiptError",
    );
  }

  static goodsReceiptConflict(receiptId: string): FulfillmentError {
    return new FulfillmentError(
      `goods receipt ${receiptId} already exists with different content`,
      "GoodsReceiptConflictError",
    );
  }

  static saleLineNotFound(saleId: string, saleLineId: string): FulfillmentError {
    return new FulfillmentError(
      `sale ${saleId} has no line ${saleLineId} to deliver`,
      "DeliverySaleLineNotFoundError",
    );
  }

  static lineNotStockAffecting(saleId: string, saleLineId: string): FulfillmentError {
    return new FulfillmentError(
      `sale line ${saleId}/${saleLineId} does not affect stock and cannot be delivered`,
      "DeliveryLineNotStockAffectingError",
    );
  }

  static warehouseMismatch(
    saleId: string,
    saleLineId: string,
    expected: string,
    actual: string,
  ): FulfillmentError {
    return new FulfillmentError(
      `sale line ${saleId}/${saleLineId} belongs to warehouse ${expected}, not ${actual}`,
      "DeliveryWarehouseMismatchError",
    );
  }

  static overDelivery(
    saleId: string,
    saleLineId: string,
    remaining: string,
    requested: string,
  ): FulfillmentError {
    return new FulfillmentError(
      `sale line ${saleId}/${saleLineId} has ${remaining} pending units, cannot deliver ${requested}`,
      "OverDeliveryError",
    );
  }

  static deliveryConflict(deliveryId: string): FulfillmentError {
    return new FulfillmentError(
      `delivery ${deliveryId} already exists with different content`,
      "DeliveryConflictError",
    );
  }

  static stockPortRequired(): FulfillmentError {
    return new FulfillmentError(
      "a stock port is required to reserve stock-affecting sale lines",
      "StockPortRequiredError",
    );
  }

  static invalidReturnId(): FulfillmentError {
    return new FulfillmentError("return id must be a non-empty string", "InvalidReturnIdError");
  }

  static invalidReturnDirection(value: unknown): FulfillmentError {
    return new FulfillmentError(
      `return direction must be customer or supplier, received ${String(value)}`,
      "InvalidReturnDirectionError",
    );
  }

  static invalidReturnSource(detail: string): FulfillmentError {
    return new FulfillmentError(`invalid return source: ${detail}`, "InvalidReturnSourceError");
  }

  static invalidReturnLine(detail: string): FulfillmentError {
    return new FulfillmentError(`invalid return line: ${detail}`, "InvalidReturnLineError");
  }

  static invalidReturnQuantity(detail: string): FulfillmentError {
    return new FulfillmentError(
      `return quantity must be a positive integer: ${detail}`,
      "InvalidReturnQuantityError",
    );
  }

  static invalidReturnLots(detail: string): FulfillmentError {
    return new FulfillmentError(`invalid return lots: ${detail}`, "InvalidReturnLotsError");
  }

  static invalidReturnDestination(
    detail = "destination must be a non-empty string",
  ): FulfillmentError {
    return new FulfillmentError(
      `invalid return destination: ${detail}`,
      "InvalidReturnDestinationError",
    );
  }

  static invalidReturnReason(): FulfillmentError {
    return new FulfillmentError(
      "return reason must be a non-empty string",
      "InvalidReturnReasonError",
    );
  }

  static invalidReturnActor(): FulfillmentError {
    return new FulfillmentError(
      "return actorId must be a non-empty string",
      "InvalidReturnActorError",
    );
  }

  static invalidReturnFilter(detail: string): FulfillmentError {
    return new FulfillmentError(`invalid return filter: ${detail}`, "InvalidReturnFilterError");
  }

  static invalidReturnLineForSource(detail: string): FulfillmentError {
    return new FulfillmentError(
      `return line is not valid for its source: ${detail}`,
      "InvalidReturnLineForSourceError",
    );
  }

  static returnSourceLineNotFound(
    direction: ReturnDirection,
    sourceId: string,
    sourceLineId: string,
  ): FulfillmentError {
    return new FulfillmentError(
      `${direction} return source ${sourceId} has no line ${sourceLineId}`,
      "ReturnSourceLineNotFoundError",
    );
  }

  static returnWarehouseMismatch(
    sourceId: string,
    sourceLineId: string,
    expected: string,
    actual: string,
  ): FulfillmentError {
    return new FulfillmentError(
      `source line ${sourceId}/${sourceLineId} belongs to warehouse ${expected}, not ${actual}`,
      "ReturnWarehouseMismatchError",
    );
  }

  static overReturn(
    direction: ReturnDirection,
    sourceId: string,
    sourceLineId: string,
    remaining: string,
    requested: string,
  ): FulfillmentError {
    return new FulfillmentError(
      `${direction} return source ${sourceId}/${sourceLineId} has ${remaining} returnable units, cannot return ${requested}`,
      "OverReturnError",
    );
  }

  static returnConflict(returnId: string): FulfillmentError {
    return new FulfillmentError(
      `return ${returnId} already exists with different content`,
      "ReturnConflictError",
    );
  }

  static invalidUnitIds(detail: string): FulfillmentError {
    return new FulfillmentError(`invalid unit ids: ${detail}`, "InvalidUnitIdsError");
  }

  static unitIdsRequired(sourceId: string, sourceLineId: string): FulfillmentError {
    return new FulfillmentError(
      `line ${sourceId}/${sourceLineId} tracks units and requires unitIds`,
      "UnitIdsRequiredError",
    );
  }

  static unitIdsQuantityMismatch(
    sourceId: string,
    sourceLineId: string,
    expected: string,
    actual: number,
  ): FulfillmentError {
    return new FulfillmentError(
      `line ${sourceId}/${sourceLineId} needs ${expected} unit ids, received ${String(actual)}`,
      "UnitIdsQuantityMismatchError",
    );
  }

  static unitIdsNotAllowed(sourceId: string, sourceLineId: string): FulfillmentError {
    return new FulfillmentError(
      `line ${sourceId}/${sourceLineId} does not track units and cannot carry unitIds`,
      "UnitIdsNotAllowedError",
    );
  }
}
