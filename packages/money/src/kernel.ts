// Objeto de invocación del kernel: agrupa la superficie pública de valores para usarla desde un solo objeto.
import { Currency } from "./currency.js";
import {
  ISO_4217_PUBLISHED,
  listIsoCurrencies,
  listIsoCurrenciesWithoutMinorUnit,
} from "./currency-catalog.js";
import { Decimal } from "./decimal.js";
import { ExchangeRate } from "./exchange-rate.js";
import { Money } from "./money.js";
import { MoneyError } from "./money-errors.js";
import { DEFAULT_ROUNDING_MODE } from "./rounding.js";

export const money = Object.freeze({
  Currency,
  DEFAULT_ROUNDING_MODE,
  Decimal,
  ExchangeRate,
  ISO_4217_PUBLISHED,
  Money,
  MoneyError,
  listIsoCurrencies,
  listIsoCurrenciesWithoutMinorUnit,
});
