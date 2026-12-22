import type {
  CalculationDto,
  PartySnapshotDto,
  QuoteDto,
  QuoteLineDto,
  SaleDto,
  SaleLineDto,
} from "./dto.js";
import type { Quote, Sale } from "../../domain/sales/index.js";

export function toQuoteDto(quote: Quote): QuoteDto {
  return Object.freeze({
    id: quote.id,
    direction: quote.direction,
    status: quote.status,
    revision: quote.revision,
    counterparty: toPartyDto(quote.counterparty),
    currency: quote.currency,
    pricesIncludeTaxes: quote.pricesIncludeTaxes,
    validUntil: quote.validUntil === null ? null : new Date(quote.validUntil.getTime()),
    roundingPolicy: quote.roundingPolicy,
    globalDiscount: quote.globalDiscount,
    lines: quote.lines.map((line, index) => {
      const calc = quote.calculation.lines[index];
      if (calc === undefined) {
        throw new Error("quote calculation is missing a line snapshot");
      }
      const dto: QuoteLineDto = {
        lineId: line.lineId,
        kind: line.kind,
        sellableId: line.sellableId,
        description: line.description,
        quantity: line.quantity,
        warrantyPolicy: line.warrantyPolicy,
        calculation: calc,
      };
      return Object.freeze(dto);
    }),
    calculation: toCalculationDto(quote.calculation),
  });
}

export function toSaleDto(sale: Sale): SaleDto {
  return Object.freeze({
    id: sale.id,
    quoteId: sale.quoteId,
    status: sale.status,
    revision: sale.revision,
    counterparty: toPartyDto(sale.counterparty),
    currency: sale.currency,
    pricesIncludeTaxes: sale.pricesIncludeTaxes,
    roundingPolicy: sale.roundingPolicy,
    globalDiscount: sale.globalDiscount,
    lines: sale.lines.map((line, index) => {
      const calc = sale.calculation.lines[index];
      if (calc === undefined) {
        throw new Error("sale calculation is missing a line snapshot");
      }
      const dto: SaleLineDto = {
        lineId: line.lineId,
        kind: line.kind,
        sellableId: line.sellableId,
        description: line.description,
        quantity: line.quantity,
        warrantyPolicy: line.warrantyPolicy,
        calculation: calc,
      };
      return Object.freeze(dto);
    }),
    calculation: toCalculationDto(sale.calculation),
  });
}

function toPartyDto(party: Quote["counterparty"]): PartySnapshotDto {
  return Object.freeze({
    partyId: party.partyId,
    name: party.name,
    taxId: party.taxId,
    taxCondition: party.taxCondition,
    address: party.address,
  });
}

function toCalculationDto(calculation: Quote["calculation"]): CalculationDto {
  return Object.freeze({
    currency: calculation.currency,
    pricesIncludeTaxes: calculation.pricesIncludeTaxes,
    roundingPolicy: calculation.roundingPolicy,
    lines: calculation.lines,
    totals: calculation.totals,
    taxSummary: calculation.taxSummary,
  });
}
