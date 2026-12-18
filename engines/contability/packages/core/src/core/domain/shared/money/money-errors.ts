import { MoneyError as KernelMoneyError } from "@pazos-dev/money";

/**
 * Códigos estables del dominio monetario de Contabilidad: los siete de siempre.
 * El kernel además usa `INVALID_DECIMAL` para su `Decimal`; no forma parte de este contrato:
 * `MoneyFactor.fromDecimal` lo traduce a `INVALID_FACTOR` y el resto de la superficie no lo expone.
 */
export type MoneyErrorCode =
  | "INVALID_CURRENCY"
  | "INVALID_MONEY"
  | "CURRENCY_MISMATCH"
  | "INVALID_FACTOR"
  | "DIVISION_BY_ZERO"
  | "INVALID_ROUNDING_MODE"
  | "INVALID_EXCHANGE_RATE";

/** Vista pública del error del kernel: la misma clase en runtime, con el contrato de códigos local. */
export interface MoneyError extends Error {
  readonly code: MoneyErrorCode;
}

/** El valor es la clase `MoneyError` del kernel (identidad intacta); el tipo conserva los siete códigos. */
export const MoneyError = KernelMoneyError as unknown as {
  readonly prototype: MoneyError;
  new (code: MoneyErrorCode, message: string): MoneyError;
  invalidCurrency(reason: string): MoneyError;
  invalidMoney(reason: string): MoneyError;
  invalidFactor(reason: string): MoneyError;
  currencyMismatch(reason: string): MoneyError;
  divisionByZero(reason: string): MoneyError;
  invalidRoundingMode(reason: string): MoneyError;
  invalidExchangeRate(reason: string): MoneyError;
};
