import type { CalculationDto, PartySnapshotDto } from "../sales/index.js";
import type { PurchaseCostBreakdownDto, PurchaseDto, PurchaseLineDto } from "./dto.js";
import type { Purchase } from "../../domain/purchases/index.js";

export function toPurchaseDto(purchase: Purchase): PurchaseDto {
  return Object.freeze({
    id: purchase.id,
    quoteId: purchase.quoteId,
    status: purchase.status,
    revision: purchase.revision,
    counterparty: toPartyDto(purchase.counterparty),
    currency: purchase.currency,
    pricesIncludeTaxes: purchase.pricesIncludeTaxes,
    roundingPolicy: purchase.roundingPolicy,
    globalDiscount: purchase.globalDiscount,
    costComponents: purchase.costComponents,
    lines: purchase.lines.map((line, index) => {
      const calc = purchase.calculation.lines[index];
      if (calc === undefined) {
        throw new Error("purchase calculation is missing a line snapshot");
      }
      const dto: PurchaseLineDto = {
        lineId: line.lineId,
        kind: line.kind,
        sellableId: line.sellableId,
        description: line.description,
        quantity: line.quantity,
        warrantyPolicy: line.warrantyPolicy,
        chargeKind: line.chargeKind,
        calculation: calc,
      };
      return Object.freeze(dto);
    }),
    calculation: toCalculationDto(purchase.calculation),
    costBreakdown: toCostBreakdownDto(purchase),
  });
}

function toPartyDto(party: Purchase["counterparty"]): PartySnapshotDto {
  return Object.freeze({
    partyId: party.partyId,
    name: party.name,
    taxId: party.taxId,
    taxCondition: party.taxCondition,
    address: party.address,
  });
}

function toCalculationDto(calculation: Purchase["calculation"]): CalculationDto {
  return Object.freeze({
    currency: calculation.currency,
    pricesIncludeTaxes: calculation.pricesIncludeTaxes,
    roundingPolicy: calculation.roundingPolicy,
    lines: calculation.lines,
    totals: calculation.totals,
    taxSummary: calculation.taxSummary,
  });
}

function toCostBreakdownDto(purchase: Purchase): PurchaseCostBreakdownDto {
  return Object.freeze({
    lines: purchase.costBreakdown.lines,
    totals: purchase.costBreakdown.totals,
  });
}
