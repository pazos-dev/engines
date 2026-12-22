import type { Currency, Decimal, Money } from "@pazos-dev/money";

import type {
  CommercialLineKind,
  DocumentSeriesNumbering,
  DocumentType,
  InvoiceDirection,
  InvoiceSourceType,
  InvoiceStatus,
  IssuerSnapshotValue,
  PaymentPlanInput,
  PartySnapshotProps,
  PriceSnapshot,
  SourceUsageTax,
  SupplierVoucherInput,
} from "../../domain/index.js";
import type { PartySnapshotDto } from "../sales/index.js";

export interface SupplierVoucherDto {
  readonly typeCode: string;
  readonly series: string;
  readonly number: string;
}

export interface InvoiceLineSourceInputDto {
  readonly sourceType: InvoiceSourceType;
  readonly sourceId: string;
  readonly sourceLineId: string;
  readonly quantity: Decimal;
}

export interface InvoiceLineInputDto {
  readonly lineId: string;
  readonly sources: readonly InvoiceLineSourceInputDto[];
}

export interface ConsumeSourceRequestDto {
  readonly sourceType: InvoiceSourceType;
  readonly sourceId: string;
  readonly sourceLineId: string;
  readonly quantity: Decimal;
}

export interface InvoiceDraftDto {
  readonly counterparty: PartySnapshotProps;
  readonly currency: Currency;
  readonly pricesIncludeTaxes?: boolean | undefined;
  readonly issuerSnapshot: IssuerSnapshotValue;
  readonly seriesId?: string | null | undefined;
  readonly supplierVoucher?: SupplierVoucherInput | null | undefined;
  readonly lines: readonly InvoiceLineInputDto[];
}

export interface CreateInvoiceDraftDto extends InvoiceDraftDto {
  readonly id: string;
  readonly direction: InvoiceDirection;
}

export interface UpdateInvoiceDraftDto extends InvoiceDraftDto {
  readonly invoiceId: string;
  readonly expectedRevision: number;
  readonly direction?: InvoiceDirection | undefined;
}

export interface InvoiceLineSourceDto {
  readonly sourceType: InvoiceSourceType;
  readonly sourceId: string;
  readonly sourceLineId: string;
  readonly currency: Currency;
  readonly quantity: Decimal;
  readonly lineDiscount: Money;
  readonly globalDiscount: Money;
  readonly net: Money;
  readonly taxes: readonly SourceUsageTax[];
  readonly totalTax: Money;
  readonly total: Money;
}

export interface InvoiceLineDto {
  readonly lineId: string;
  readonly kind: CommercialLineKind;
  readonly sellableId: string | null;
  readonly description: string | null;
  readonly price: PriceSnapshot;
  readonly lineDiscount: Money;
  readonly globalDiscount: Money;
  readonly net: Money;
  readonly taxes: readonly SourceUsageTax[];
  readonly totalTax: Money;
  readonly total: Money;
  readonly quantity: Decimal;
  readonly sources: readonly InvoiceLineSourceDto[];
}

export interface InvoiceTotalsDto {
  readonly lineDiscounts: Money;
  readonly globalDiscounts: Money;
  readonly net: Money;
  readonly taxes: Money;
  readonly total: Money;
}

export interface InvoiceDto {
  readonly id: string;
  readonly direction: InvoiceDirection;
  readonly status: InvoiceStatus;
  readonly revision: number;
  readonly counterparty: PartySnapshotDto;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly issuerSnapshot: IssuerSnapshotValue;
  readonly seriesId: string | null;
  readonly supplierVoucher: SupplierVoucherDto | null;
  readonly number: number | null;
  readonly issuedAt: Date | null;
  readonly accountingDate: string | null;
  readonly lines: readonly InvoiceLineDto[];
  readonly totals: InvoiceTotalsDto;
}

export interface IssueInvoiceOptionsDto {
  readonly idempotencyKey: string;
  readonly accountingDate?: string | undefined;
  readonly paymentPlan: PaymentPlanInput;
}

export interface ListInvoicesQuery {
  readonly limit: number;
  readonly after?: string | null | undefined;
  readonly status?: InvoiceStatus | undefined;
  readonly direction?: InvoiceDirection | undefined;
  readonly partyId?: string | undefined;
}

export interface RegisterDocumentSeriesDto {
  readonly id: string;
  readonly documentType: DocumentType;
  readonly seriesCode: string;
  readonly numbering: DocumentSeriesNumbering;
  readonly rangeFrom?: number | undefined;
  readonly rangeTo?: number | undefined;
  readonly active?: boolean | undefined;
}

export interface SetDocumentSeriesActiveDto {
  readonly seriesId: string;
  readonly active: boolean;
}

export interface DocumentSeriesDto {
  readonly id: string;
  readonly documentType: DocumentType;
  readonly seriesCode: string;
  readonly numbering: DocumentSeriesNumbering;
  readonly rangeFrom: number;
  readonly rangeTo: number;
  readonly active: boolean;
}

export type { Money };
