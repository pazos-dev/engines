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
}
