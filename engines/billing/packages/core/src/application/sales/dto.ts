import type { Decimal, Money } from "@pazos-dev/money";
import type { Currency } from "@pazos-dev/money";

import type {
  CalculationTotals,
  CalculatedLine,
  CommercialLineKind,
  DiscountInput,
  RoundingPolicy,
  TaxSummarySnapshot,
} from "../../domain/calculation/index.js";
import type {
  LineInput,
  PartySnapshotProps,
  QuoteDirection,
  QuoteStatus,
  SaleStatus,
} from "../../domain/sales/index.js";
import type { WarrantyPolicySnapshot } from "../../domain/shared/index.js";

export interface PartySnapshotDto {
  readonly partyId: string;
  readonly name: string;
  readonly taxId: string | null;
  readonly taxCondition: string | null;
  readonly address: string | null;
}

export interface CalculationDto {
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly roundingPolicy: RoundingPolicy;
  readonly lines: readonly CalculatedLine[];
  readonly totals: CalculationTotals;
  readonly taxSummary: readonly TaxSummarySnapshot[];
}

export interface QuoteLineDto {
  readonly lineId: string;
  readonly kind: CommercialLineKind;
  readonly sellableId: string | null;
  readonly description: string | null;
  readonly quantity: Decimal;
  readonly warrantyPolicy: WarrantyPolicySnapshot | null;
  readonly calculation: CalculatedLine;
}

export interface SaleLineDto {
  readonly lineId: string;
  readonly kind: CommercialLineKind;
  readonly sellableId: string | null;
  readonly description: string | null;
  readonly quantity: Decimal;
  readonly warrantyPolicy: WarrantyPolicySnapshot | null;
  readonly calculation: CalculatedLine;
}

export interface QuoteDto {
  readonly id: string;
  readonly direction: QuoteDirection;
  readonly status: QuoteStatus;
  readonly revision: number;
  readonly counterparty: PartySnapshotDto;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly validUntil: Date | null;
  readonly roundingPolicy: RoundingPolicy;
  readonly globalDiscount: DiscountInput | null;
  readonly lines: readonly QuoteLineDto[];
  readonly calculation: CalculationDto;
}

export interface SaleDto {
  readonly id: string;
  readonly quoteId: string | null;
  readonly status: SaleStatus;
  readonly revision: number;
  readonly counterparty: PartySnapshotDto;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly roundingPolicy: RoundingPolicy;
  readonly globalDiscount: DiscountInput | null;
  readonly lines: readonly SaleLineDto[];
  readonly calculation: CalculationDto;
}

export interface QuoteDraftDto {
  readonly counterparty: PartySnapshotProps;
  readonly currency: Currency;
  readonly pricesIncludeTaxes?: boolean | undefined;
  readonly validUntil?: Date | null | undefined;
  readonly roundingPolicy?: RoundingPolicy | undefined;
  readonly globalDiscount?: DiscountInput | null | undefined;
  readonly lines: readonly LineInput[];
}

export interface CreateQuoteDto extends QuoteDraftDto {
  readonly id: string;
  readonly direction: QuoteDirection;
}

export interface UpdateQuoteDto extends QuoteDraftDto {
  readonly quoteId: string;
  readonly expectedRevision: number;
}

export interface QuoteRevisionCommandDto {
  readonly quoteId: string;
  readonly expectedRevision: number;
}

export interface AcceptQuoteDto extends QuoteRevisionCommandDto {
  readonly now: Date;
}

export interface MarkQuoteExpiredDto extends QuoteRevisionCommandDto {
  readonly now: Date;
}

export interface ConvertQuoteDto {
  readonly quoteId: string;
  readonly saleId: string;
  readonly idempotencyKey?: string | undefined;
}

export interface SaleDraftDto {
  readonly counterparty: PartySnapshotProps;
  readonly currency: Currency;
  readonly pricesIncludeTaxes?: boolean | undefined;
  readonly roundingPolicy?: RoundingPolicy | undefined;
  readonly globalDiscount?: DiscountInput | null | undefined;
  readonly lines: readonly LineInput[];
}

export interface CreateSaleDto extends SaleDraftDto {
  readonly id: string;
}

export interface UpdateSaleDto extends SaleDraftDto {
  readonly saleId: string;
  readonly expectedRevision: number;
}

export interface SaleRevisionCommandDto {
  readonly saleId: string;
  readonly expectedRevision: number;
}

export interface ListQuotesQuery {
  readonly limit: number;
  readonly after?: string | null | undefined;
  readonly direction?: QuoteDirection | undefined;
  readonly status?: QuoteStatus | undefined;
  readonly partyId?: string | undefined;
}

export interface ListSalesQuery {
  readonly limit: number;
  readonly after?: string | null | undefined;
  readonly status?: SaleStatus | undefined;
  readonly partyId?: string | undefined;
}

export type { Money };
