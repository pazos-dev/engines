import type { CurrencyJSON } from "../currency/index.js";

/** Representación serializada de un valor Money. */
export interface MoneyJSON {
  readonly minorUnits: string;
  readonly currency: CurrencyJSON;
}
