// Objeto de invocación del kernel: agrupa la superficie pública de valores para usarla desde un solo objeto.
import {
  Currency,
  ISO_4217_PUBLISHED,
  listIsoCurrencies,
  listIsoCurrenciesWithoutMinorUnit,
} from "./currency/index.js";
import { Decimal } from "./decimal/index.js";
import { ExchangeRate } from "./exchange-rate/index.js";
import { MoneyError } from "./errors/index.js";
import { Money } from "./money/index.js";
import { DEFAULT_ROUNDING_MODE } from "./shared/index.js";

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
