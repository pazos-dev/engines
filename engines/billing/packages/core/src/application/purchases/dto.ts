import type { Currency, Decimal, Money } from "@pazos-dev/money";

import type {
  CalculatedLine,
  CommercialLineKind,
  DiscountInput,
  RoundingPolicy,
} from "../../domain/calculation/index.js";
import type { PartySnapshotProps } from "../../domain/sales/index.js";
import type { WarrantyPolicySnapshot } from "../../domain/shared/index.js";
import type { PartySnapshotDto, CalculationDto } from "../sales/index.js";
import type {
  PurchaseCostComponent,
  PurchaseCostComponentInput,
  PurchaseCostComponentKind,
  PurchaseLineCost,
  PurchaseLineInput,
  PurchaseCostTotals,
  PurchaseStatus,
} from "../../domain/purchases/index.js";

export interface PurchaseLineDto {
  readonly lineId: string;
  readonly kind: CommercialLineKind;
  readonly sellableId: string | null;
  readonly description: string | null;
  readonly quantity: Decimal;
  readonly warrantyPolicy: WarrantyPolicySnapshot | null;
  readonly chargeKind: PurchaseCostComponentKind | null;
  readonly calculation: CalculatedLine;
}

export interface PurchaseCostBreakdownDto {
  readonly lines: readonly PurchaseLineCost[];
  readonly totals: PurchaseCostTotals;
}

export interface PurchaseDto {
  readonly id: string;
  readonly quoteId: string | null;
  readonly status: PurchaseStatus;
  readonly revision: number;
  readonly counterparty: PartySnapshotDto;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly roundingPolicy: RoundingPolicy;
  readonly globalDiscount: DiscountInput | null;
  readonly costComponents: readonly PurchaseCostComponent[];
  readonly lines: readonly PurchaseLineDto[];
  readonly calculation: CalculationDto;
  readonly costBreakdown: PurchaseCostBreakdownDto;
}

export interface PurchaseDraftDto {
  readonly counterparty: PartySnapshotProps;
  readonly currency: Currency;
  readonly pricesIncludeTaxes?: boolean | undefined;
  readonly roundingPolicy?: RoundingPolicy | undefined;
  readonly globalDiscount?: DiscountInput | null | undefined;
  readonly costComponents?: readonly PurchaseCostComponentInput[] | undefined;
  readonly lines: readonly PurchaseLineInput[];
}

export interface CreatePurchaseDto extends PurchaseDraftDto {
  readonly id: string;
}

export interface UpdatePurchaseDto extends PurchaseDraftDto {
  readonly purchaseId: string;
  readonly expectedRevision: number;
}

export interface PurchaseRevisionCommandDto {
  readonly purchaseId: string;
  readonly expectedRevision: number;
}

export interface ConvertPurchaseQuoteDto {
  readonly quoteId: string;
  readonly purchaseId: string;
  readonly idempotencyKey?: string | undefined;
}

export interface ListPurchasesQuery {
  readonly limit: number;
  readonly after?: string | null | undefined;
  readonly status?: PurchaseStatus | undefined;
  readonly partyId?: string | undefined;
}

export type { Money };
