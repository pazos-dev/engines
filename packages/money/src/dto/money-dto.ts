import type { CurrencyJSON } from "./currency-dto.js";

/** Representación serializada de un valor Money. */
export interface MoneyJSON {
  readonly minorUnits: string;
  readonly currency: CurrencyJSON;
}
