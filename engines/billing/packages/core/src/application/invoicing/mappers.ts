import type { DocumentSeries, Invoice } from "../../domain/index.js";
import type { PartySnapshotDto } from "../sales/index.js";
import type {
  DocumentSeriesDto,
  InvoiceDto,
  InvoiceLineDto,
  InvoiceLineSourceDto,
  InvoiceTotalsDto,
} from "./dto.js";

export function toInvoiceDto(invoice: Invoice): InvoiceDto {
  const supplierVoucher =
    invoice.supplierVoucher === null
      ? null
      : Object.freeze({
          typeCode: invoice.supplierVoucher.typeCode,
          series: invoice.supplierVoucher.series,
          number: invoice.supplierVoucher.number,
        });
  return Object.freeze({
    id: invoice.id,
    direction: invoice.direction,
    status: invoice.status,
    revision: invoice.revision,
    counterparty: toPartyDto(invoice.counterparty),
    currency: invoice.currency,
    pricesIncludeTaxes: invoice.pricesIncludeTaxes,
    issuerSnapshot: invoice.issuerSnapshot.value,
    seriesId: invoice.seriesId,
    supplierVoucher,
    number: invoice.number,
    issuedAt: invoice.issuedAt === null ? null : new Date(invoice.issuedAt.getTime()),
    accountingDate: invoice.accountingDate,
    lines: Object.freeze(invoice.lines.map(toLineDto)),
    totals: toTotalsDto(invoice.totals),
  });
}

export function toDocumentSeriesDto(series: DocumentSeries): DocumentSeriesDto {
  return Object.freeze({
    id: series.id,
    documentType: series.documentType,
    seriesCode: series.seriesCode,
    numbering: series.numbering,
    rangeFrom: series.rangeFrom,
    rangeTo: series.rangeTo,
    active: series.active,
  });
}

export function toLineSourceDto(
  source: Invoice["lines"][number]["sources"][number],
): InvoiceLineSourceDto {
  return Object.freeze({
    sourceType: source.sourceType,
    sourceId: source.sourceId,
    sourceLineId: source.sourceLineId,
    currency: source.currency,
    quantity: source.quantity,
    lineDiscount: source.lineDiscount,
    globalDiscount: source.globalDiscount,
    net: source.net,
    taxes: Object.freeze([...source.taxes]),
    totalTax: source.totalTax,
    total: source.total,
  });
}

function toLineDto(line: Invoice["lines"][number]): InvoiceLineDto {
  return Object.freeze({
    lineId: line.lineId,
    kind: line.snapshot.kind,
    sellableId: line.snapshot.sellableId,
    description: line.snapshot.description,
    price: line.snapshot.price,
    lineDiscount: line.lineDiscount,
    globalDiscount: line.globalDiscount,
    net: line.net,
    taxes: line.taxes,
    totalTax: line.totalTax,
    total: line.total,
    quantity: line.quantity,
    sources: Object.freeze(line.sources.map(toLineSourceDto)),
  });
}

function toTotalsDto(totals: Invoice["totals"]): InvoiceTotalsDto {
  return Object.freeze({
    lineDiscounts: totals.lineDiscounts,
    globalDiscounts: totals.globalDiscounts,
    net: totals.net,
    taxes: totals.taxes,
    total: totals.total,
  });
}

export function toPartyDto(party: Invoice["counterparty"]): PartySnapshotDto {
  return Object.freeze({
    partyId: party.partyId,
    name: party.name,
    taxId: party.taxId,
    taxCondition: party.taxCondition,
    address: party.address,
  });
}
