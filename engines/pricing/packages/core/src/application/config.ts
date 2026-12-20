import type { Currency } from "@pazos-dev/money";

export type DefaultCurrencySource =
  | ReadonlyMap<string, Currency>
  | Readonly<Record<string, Currency | undefined>>
  | ((companyId: string) => Currency | undefined);

/** Configuracion del motor: la moneda por defecto se declara por empresa, nunca global. */
export interface PricingConfig {
  readonly defaultCurrency?: DefaultCurrencySource | undefined;
}

export function defaultCurrencyFor(
  config: PricingConfig | undefined,
  companyId: string,
): Currency | undefined {
  const source = config?.defaultCurrency;
  if (source === undefined) return undefined;
  if (typeof source === "function") return source(companyId);
  if (source instanceof Map) return source.get(companyId);
  if (typeof source === "object" && source !== null) {
    if (typeof (source as ReadonlyMap<string, Currency>).get === "function") {
      return (source as ReadonlyMap<string, Currency>).get(companyId);
    }
    return (source as Readonly<Record<string, Currency | undefined>>)[companyId];
  }
  return undefined;
}
