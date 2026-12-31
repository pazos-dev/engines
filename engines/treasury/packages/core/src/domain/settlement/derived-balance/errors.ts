import { DomainError } from "../../shared/index.js";

/** Errores del saldo derivado: obligacion menos notas e imputaciones activas (DT5). */
export class DerivedBalanceError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidObligationId(
    message = "derived balance obligationId must be a non-empty string",
  ): DerivedBalanceError {
    return new DerivedBalanceError(message, "InvalidDerivedBalanceObligationIdError");
  }

  static invalidObligationAmount(
    message = "derived balance obligationAmount must be a non-negative Money",
  ): DerivedBalanceError {
    return new DerivedBalanceError(message, "InvalidDerivedBalanceObligationAmountError");
  }

  static invalidNoteAmount(
    message = "derived balance notes must be non-negative Money values",
  ): DerivedBalanceError {
    return new DerivedBalanceError(message, "InvalidDerivedBalanceNoteAmountError");
  }

  static currencyMismatch(
    message = "derived balance components must share the obligation currency",
  ): DerivedBalanceError {
    return new DerivedBalanceError(message, "DerivedBalanceCurrencyMismatchError");
  }

  static negativeBalance(obligationId: string, amount: string): DerivedBalanceError {
    return new DerivedBalanceError(
      `derived balance for obligation ${obligationId} would be negative: ${amount}`,
      "DerivedBalanceNegativeBalanceError",
    );
  }
}
