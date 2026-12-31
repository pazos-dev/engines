import { Currency, Decimal, ExchangeRate, Money } from "@pazos-dev/money";

/** Kernel monetario compartido: dependencia directa declarada del adaptador. */
export const moneyKernel = { Currency, Decimal, ExchangeRate, Money } as const;

export type ValuationCurrency = Currency;
