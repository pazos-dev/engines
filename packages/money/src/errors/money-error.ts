/** Códigos estables del dominio monetario. */
export type MoneyErrorCode =
  | "INVALID_CURRENCY"
  | "INVALID_MONEY"
  | "INVALID_DECIMAL"
  | "CURRENCY_MISMATCH"
  | "INVALID_FACTOR"
  | "DIVISION_BY_ZERO"
  | "INVALID_ROUNDING_MODE"
  | "INVALID_EXCHANGE_RATE";

/** Excepción del dominio con código estable; los adaptadores la traducen a su modelo de errores. */
export class MoneyError extends Error {
  readonly code: MoneyErrorCode;

  constructor(code: MoneyErrorCode, message: string) {
    super(message);
    this.name = "MoneyError";
    this.code = code;
  }

  static invalidCurrency(reason: string): MoneyError {
    return new MoneyError("INVALID_CURRENCY", `Invalid currency: ${reason}.`);
  }

  static invalidMoney(reason: string): MoneyError {
    return new MoneyError("INVALID_MONEY", `Invalid money: ${reason}.`);
  }

  static invalidDecimal(reason: string): MoneyError {
    return new MoneyError("INVALID_DECIMAL", `Invalid decimal: ${reason}.`);
  }

  static currencyMismatch(reason: string): MoneyError {
    return new MoneyError("CURRENCY_MISMATCH", `Currency mismatch: ${reason}.`);
  }

  /** Conservado para el adaptador MoneyFactor de Contabilidad (T13); el kernel no lo usa. */
  static invalidFactor(reason: string): MoneyError {
    return new MoneyError("INVALID_FACTOR", `Invalid factor: ${reason}.`);
  }

  static divisionByZero(reason: string): MoneyError {
    return new MoneyError("DIVISION_BY_ZERO", `Division by zero: ${reason}.`);
  }

  static invalidRoundingMode(reason: string): MoneyError {
    return new MoneyError("INVALID_ROUNDING_MODE", `Invalid rounding mode: ${reason}.`);
  }

  /**
   * Una tasa es exacta, estrictamente positiva y va de una moneda a otra distinta. Un par que no
   * corresponde a la conversión pedida se rechaza igual que un factor que no es un decimal positivo.
   */
  static invalidExchangeRate(reason: string): MoneyError {
    return new MoneyError("INVALID_EXCHANGE_RATE", `Invalid exchange rate: ${reason}.`);
  }
}
