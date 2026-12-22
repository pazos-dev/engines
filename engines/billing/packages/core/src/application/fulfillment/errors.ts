import type { Decimal } from "@pazos-dev/money";

import { ApplicationError } from "../shared/errors/application-error.js";

/** Errores del puerto de existencias, alineados con las categorias estables de Inventory. */
export class StockError extends ApplicationError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidRequest(detail: string): StockError {
    return new StockError(`invalid stock request: ${detail}`, "InvalidStockRequestError");
  }

  static insufficientAvailableStock(
    articleId: string,
    warehouseId: string,
    available: Decimal,
    requested: Decimal,
  ): StockError {
    return new StockError(
      `insufficient available stock for article ${articleId} in warehouse ${warehouseId}: available ${available.toDecimal()}, requested ${requested.toDecimal()}`,
      "InsufficientAvailableStockError",
    );
  }

  static insufficientStock(
    articleId: string,
    warehouseId: string,
    available: Decimal,
    requested: Decimal,
    lotId: string | null = null,
  ): StockError {
    const where =
      lotId === null
        ? `article ${articleId} in warehouse ${warehouseId}`
        : `article ${articleId} lot ${lotId} in warehouse ${warehouseId}`;
    return new StockError(
      `insufficient stock for ${where}: available ${available.toDecimal()}, requested ${requested.toDecimal()}`,
      "InsufficientStockError",
    );
  }

  static invalidTransition(detail: string): StockError {
    return new StockError(
      `invalid reservation transition: ${detail}`,
      "InvalidReservationTransitionError",
    );
  }

  static ambiguousSelection(
    reference: string,
    articleId: string,
    warehouseId: string,
    candidates: number,
  ): StockError {
    return new StockError(
      `${String(candidates)} open reservations match reference ${reference} for article ${articleId} in warehouse ${warehouseId}`,
      "ReservationSelectionAmbiguousError",
    );
  }

  static consumptionConflict(detail: string): StockError {
    return new StockError(
      `reservation consumption conflict: ${detail}`,
      "ReservationConsumptionConflictError",
    );
  }

  static targetNotOpen(detail: string): StockError {
    return new StockError(`reservation is not open: ${detail}`, "ReservationTargetNotOpenError");
  }
}
