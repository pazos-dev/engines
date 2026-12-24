import type { Currency, Decimal, Money } from "@pazos-dev/money";

import type { PriceSnapshot, LinePriceInput } from "./value-objects/price-snapshot.js";
import type { RoundingPolicy } from "./value-objects/rounding-policy.js";

export type CommercialLineKind = "product" | "service" | "manual-service" | "charge";
export type PurchaseTaxTreatment = "credit" | "cost";
export type TaxApplicationStatus = "taxed" | "exempt" | "notSubject";

export interface TaxDefinitionDataInput {
  readonly taxDefinitionId: string;
  readonly code: string;
  readonly name: string;
  readonly rate: Decimal;
  readonly purchaseTreatment: PurchaseTaxTreatment;
}

export interface TaxApplicationInput {
  readonly status: TaxApplicationStatus;
  readonly definition: TaxDefinitionDataInput;
}

export type DiscountInput =
  | { readonly kind: "amount"; readonly amount: Money }
  | { readonly kind: "rate"; readonly rate: Decimal };

export interface StockEffectInput {
  readonly articleId: string;
  readonly warehouseId: string;
  readonly lotIds?: readonly string[] | undefined;
}

export interface CommercialLineInput {
  readonly lineId?: string | undefined;
  readonly kind: CommercialLineKind;
  readonly sellableId?: string | undefined;
  readonly description?: string | undefined;
  readonly quantity: Decimal;
  readonly unitPrice: LinePriceInput;
  readonly lineDiscount?: DiscountInput | undefined;
  readonly taxes?: readonly TaxApplicationInput[] | undefined;
  readonly stockEffect?: StockEffectInput | undefined;
}

export interface CommercialCalculationInput {
  readonly currency: Currency;
  readonly pricesIncludeTaxes?: boolean | undefined;
  readonly roundingPolicy?: RoundingPolicy | undefined;
  readonly globalDiscount?: DiscountInput | undefined;
  readonly lines: readonly CommercialLineInput[];
}

export interface TaxApplicationSnapshot {
  readonly status: TaxApplicationStatus;
  readonly taxDefinitionId: string;
  readonly code: string;
  readonly name: string;
  readonly rate: Decimal;
  readonly base: Money;
  readonly amount: Money;
  readonly purchaseTreatment: PurchaseTaxTreatment;
}

export interface CalculatedLine {
  readonly lineId: string | null;
  readonly kind: CommercialLineKind;
  readonly quantity: Decimal;
  readonly price: PriceSnapshot;
  readonly gross: Money;
  readonly lineDiscount: Money;
  readonly lineNet: Money;
  readonly globalDiscount: Money;
  readonly discounted: Money;
  readonly net: Money;
  readonly taxes: readonly TaxApplicationSnapshot[];
  readonly totalTax: Money;
  readonly total: Money;
}

export interface TaxSummarySnapshot {
  readonly status: TaxApplicationStatus;
  readonly taxDefinitionId: string;
  readonly code: string;
  readonly name: string;
  readonly rate: Decimal;
  readonly purchaseTreatment: PurchaseTaxTreatment;
  readonly base: Money;
  readonly amount: Money;
}

export interface CalculationTotals {
  readonly gross: Money;
  readonly lineDiscounts: Money;
  readonly lineNet: Money;
  readonly globalDiscount: Money;
  readonly discounted: Money;
  readonly net: Money;
  readonly taxes: Money;
  readonly total: Money;
}

export interface PreparedLineTaxData {
  readonly discounted: Money;
  readonly taxes: readonly ValidatedTaxApplication[];
}

export interface ValidatedTaxDefinition {
  readonly taxDefinitionId: string;
  readonly code: string;
  readonly name: string;
  readonly rate: Decimal;
  readonly purchaseTreatment: PurchaseTaxTreatment;
}

export interface ValidatedTaxApplication {
  readonly status: TaxApplicationStatus;
  readonly definition: ValidatedTaxDefinition;
}
