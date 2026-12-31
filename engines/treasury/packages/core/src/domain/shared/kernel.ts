// Reexporta el kernel monetario para que adaptadores externos al core puedan reconstruir entidades
// sin declarar una dependencia directa sobre @pazos-dev/money.
export { Currency, Decimal, ExchangeRate, Money } from "@pazos-dev/money";
export type { CurrencyJSON, ExchangeRateJSON, MoneyJSON } from "@pazos-dev/money";
