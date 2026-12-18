import type { MoneyErrorCode as KernelMoneyErrorCode } from "@pazos-dev/money";

export { MoneyError } from "@pazos-dev/money";

/**
 * Códigos estables del dominio monetario. Es la misma unión que publica `@pazos-dev/money`; se
 * enumera acá porque el contrato de Contabilidad los declara en su propia superficie.
 */
export type MoneyErrorCode =
  | "INVALID_CURRENCY"
  | "INVALID_MONEY"
  | "INVALID_DECIMAL"
  | "CURRENCY_MISMATCH"
  | "INVALID_FACTOR"
  | "DIVISION_BY_ZERO"
  | "INVALID_ROUNDING_MODE"
  | "INVALID_EXCHANGE_RATE";

type MoneyErrorCodesMatchKernel = [MoneyErrorCode] extends [KernelMoneyErrorCode]
  ? [KernelMoneyErrorCode] extends [MoneyErrorCode]
    ? true
    : never
  : never;

// Si la unión local se aparta de la del kernel, este `true` deja de compilar.
export const moneyErrorCodesMatchKernel: MoneyErrorCodesMatchKernel = true;
