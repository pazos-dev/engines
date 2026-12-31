import type { Decimal, Money } from "@pazos-dev/money";
import { ValuationPostgresError } from "./errors.js";
import { moneyKernel, type ValuationCurrency } from "./money-kernel.js";

const PG_BIGINT_MIN = -9_223_372_036_854_775_808n;
const PG_BIGINT_MAX = 9_223_372_036_854_775_807n;
const INTEGER_TEXT = /^-?(?:0|[1-9][0-9]*)$/;

export interface MethodConfigRow {
  readonly id: string;
  readonly method: string;
  readonly warehouse_id: string | null;
  readonly recorded_at: Date;
}

export interface SettingsRow {
  readonly functional_currency_code: string;
  readonly functional_currency_scale: number;
}

export interface WeightedStateRow {
  readonly article_id: string;
  readonly warehouse_id: string;
  readonly quantity: string;
  readonly total_cost_minor_units: string;
  readonly currency_code: string;
  readonly currency_scale: number;
}

export interface CostEntryRow {
  readonly id: string;
  readonly article_id: string;
  readonly warehouse_id: string;
  readonly source_kind: string;
  readonly source_reference_id: string;
  readonly quantity: string;
  readonly document_minor_units: string;
  readonly document_currency_code: string;
  readonly document_currency_scale: number;
  readonly exchange_rate_from_code: string | null;
  readonly exchange_rate_from_scale: number | null;
  readonly exchange_rate_to_code: string | null;
  readonly exchange_rate_to_scale: number | null;
  readonly exchange_rate_factor: string | null;
  readonly functional_minor_units: string;
  readonly functional_currency_code: string;
  readonly functional_currency_scale: number;
  readonly unit_cost: string;
  readonly occurred_at: Date;
  readonly recorded_at: Date;
}

export interface CostLayerRow {
  readonly id: string;
  readonly entry_id: string;
  readonly article_id: string;
  readonly warehouse_id: string;
  readonly source_kind: string;
  readonly source_reference_id: string;
  readonly quantity: string;
  readonly remaining_quantity: string;
  readonly remaining_cost_minor_units: string;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly sequence: number;
  readonly occurred_at: Date;
  readonly recorded_at: Date;
}

export interface CostOfSaleRow {
  readonly id: string;
  readonly article_id: string;
  readonly warehouse_id: string;
  readonly source_kind: string;
  readonly source_reference_id: string;
  readonly quantity: string;
  readonly cost_minor_units: string;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly method: string;
  readonly occurred_at: Date;
  readonly recorded_at: Date;
}

export interface ConsumptionRow {
  readonly layer_id: string;
  readonly quantity: string;
  readonly cost_minor_units: string;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly sequence: number;
}

export interface CostOutflowRow {
  readonly id: string;
  readonly purpose: string;
  readonly article_id: string;
  readonly warehouse_id: string;
  readonly source_kind: string;
  readonly source_reference_id: string;
  readonly quantity: string;
  readonly cost_minor_units: string;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly method: string;
  readonly target_entry_id: string | null;
  readonly occurred_at: Date;
  readonly recorded_at: Date;
}

export interface CostTransferRow {
  readonly id: string;
  readonly article_id: string;
  readonly origin_warehouse_id: string;
  readonly destination_warehouse_id: string;
  readonly source_kind: string;
  readonly source_reference_id: string;
  readonly quantity: string;
  readonly cost_minor_units: string;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly origin_method: string;
  readonly destination_method: string;
  readonly occurred_at: Date;
  readonly recorded_at: Date;
}

export interface AdjustmentRow {
  readonly id: string;
  readonly article_id: string;
  readonly warehouse_id: string;
  readonly source_kind: string;
  readonly source_reference_id: string;
  readonly target_entry_id: string | null;
  readonly amount_minor_units: string;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly reason: string;
  readonly occurred_at: Date;
  readonly recorded_at: Date;
}

export interface ClosedPeriodRow {
  readonly id: string;
  readonly starts_at: Date;
  readonly ends_at: Date;
  readonly closed_at: Date;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function encodeMinorUnits(value: bigint): string {
  if (typeof value !== "bigint") {
    throw ValuationPostgresError.invalidStoredValue("minorUnits", "expected a bigint");
  }
  if (value < PG_BIGINT_MIN || value > PG_BIGINT_MAX) {
    throw ValuationPostgresError.storedValueOutOfRange("minorUnits", value);
  }
  return value.toString();
}

export function decodeMinorUnits(value: unknown, field = "minorUnits"): bigint {
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value !== "string" || !INTEGER_TEXT.test(value)) {
    throw ValuationPostgresError.invalidStoredValue(
      field,
      "expected a canonical integer string from a BIGINT column",
    );
  }
  const parsed = BigInt(value);
  if (parsed < PG_BIGINT_MIN || parsed > PG_BIGINT_MAX) {
    throw ValuationPostgresError.storedValueOutOfRange(field, parsed);
  }
  return parsed;
}

export function decodeDecimal(value: unknown, field: string): Decimal {
  if (typeof value !== "string") {
    throw ValuationPostgresError.invalidStoredValue(field, "expected a decimal string");
  }
  try {
    return moneyKernel.Decimal.fromDecimal(value);
  } catch (error) {
    throw ValuationPostgresError.invalidStoredValue(field, errorText(error), { cause: error });
  }
}

export function currencyFromRow(code: unknown, scale: unknown): ValuationCurrency {
  if (typeof code !== "string" || typeof scale !== "number") {
    throw ValuationPostgresError.invalidStoredValue("currency", "expected code and scale");
  }
  try {
    return moneyKernel.Currency.create(code, scale);
  } catch (error) {
    throw ValuationPostgresError.invalidStoredValue("currency", errorText(error), { cause: error });
  }
}

export function moneyFromRow(
  minorUnits: unknown,
  code: unknown,
  scale: unknown,
  field = "money",
): Money {
  return moneyKernel.Money.fromMinorUnits(
    decodeMinorUnits(minorUnits, field),
    currencyFromRow(code, scale),
  );
}
