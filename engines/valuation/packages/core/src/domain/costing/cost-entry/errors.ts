import { DomainError } from "../../shared/index.js";

/** Errores de la entrada de costo y de su conversion a moneda funcional (DV3). */
export class CostEntryError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidEntry(message = "cost entry is invalid"): CostEntryError {
    return new CostEntryError(message, "InvalidCostEntryError");
  }

  static invalidQuantity(message = "cost entry quantity must be a Quantity"): CostEntryError {
    return new CostEntryError(message, "InvalidCostEntryQuantityError");
  }

  static invalidMoney(message = "cost entry documentMoney must be a Money"): CostEntryError {
    return new CostEntryError(message, "InvalidCostEntryMoneyError");
  }

  static negativeMoney(message = "cost entry documentMoney cannot be negative"): CostEntryError {
    return new CostEntryError(message, "NegativeCostEntryMoneyError");
  }

  static invalidCurrency(
    message = "cost entry functionalCurrency must be a Currency",
  ): CostEntryError {
    return new CostEntryError(message, "InvalidCostEntryCurrencyError");
  }

  static missingExchangeRate(
    message = "a cost entry in a foreign currency requires an ExchangeRate (DV3)",
  ): CostEntryError {
    return new CostEntryError(message, "MissingCostEntryExchangeRateError");
  }

  static invalidExchangeRate(
    message = "cost entry exchangeRate must convert document currency into functional currency",
  ): CostEntryError {
    return new CostEntryError(message, "InvalidCostEntryExchangeRateError");
  }

  static invalidOccurredAt(
    message = "cost entry occurredAt must be a valid UTC instant",
  ): CostEntryError {
    return new CostEntryError(message, "InvalidCostEntryOccurredAtError");
  }

  static invalidRecordedAt(
    message = "cost entry recordedAt must be a valid UTC instant",
  ): CostEntryError {
    return new CostEntryError(message, "InvalidCostEntryRecordedAtError");
  }
}
