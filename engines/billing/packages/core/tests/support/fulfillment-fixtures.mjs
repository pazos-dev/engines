import { FulfillmentCommands, SaleCommands } from "../../dist/index.js";
import { Decimal } from "@pazos-dev/money";

import { UYU, amount } from "./fixtures.mjs";

export const NOW = new Date("2026-01-15T00:00:00.000Z");
export const LATER = new Date("2026-02-01T00:00:00.000Z");

export function dec(text) {
  return Decimal.fromDecimal(text);
}

export function productLine(overrides = {}) {
  const stockEffect = overrides.stockEffect ?? {
    articleId: overrides.articleId ?? "art-1",
    warehouseId: overrides.warehouseId ?? "wh-1",
    ...(overrides.lotIds === undefined ? {} : { lotIds: overrides.lotIds }),
  };
  return {
    lineId: overrides.lineId ?? "l1",
    kind: "product",
    sellableId: overrides.sellableId ?? "prod-1",
    quantity: overrides.quantity ?? dec("1"),
    unitPrice: overrides.unitPrice ?? {
      kind: "reference",
      source: "list",
      referenceId: "list-1",
      referencePrice: amount(overrides.price ?? "10.00"),
    },
    ...(overrides.stockEffect === null ? {} : { stockEffect }),
  };
}

export function serviceLine(overrides = {}) {
  return {
    lineId: overrides.lineId ?? "s1",
    kind: overrides.kind ?? "service",
    sellableId: overrides.kind === "manual-service" ? undefined : (overrides.sellableId ?? "svc-1"),
    description:
      overrides.description ?? (overrides.kind === "manual-service" ? "service" : undefined),
    quantity: overrides.quantity ?? dec("1"),
    unitPrice: overrides.unitPrice ?? {
      kind: "reference",
      source: "list",
      referenceId: "list-1",
      referencePrice: amount(overrides.price ?? "10.00"),
    },
  };
}

export function saleDto(overrides = {}) {
  return {
    id: overrides.id ?? "sale-1",
    counterparty: overrides.counterparty ?? { partyId: "party-1", name: "ACME" },
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    ...(overrides.roundingPolicy === undefined ? {} : { roundingPolicy: overrides.roundingPolicy }),
    lines: overrides.lines ?? [productLine()],
  };
}

export function deliveryInput(overrides = {}) {
  return {
    id: overrides.id ?? "del-1",
    ...(overrides.occurredAt === undefined ? {} : { occurredAt: overrides.occurredAt }),
    lines: overrides.lines ?? [
      {
        saleLineId: overrides.saleLineId ?? "l1",
        quantity: overrides.quantity ?? dec("1"),
        warehouseId: overrides.warehouseId ?? "wh-1",
      },
    ],
  };
}

export async function confirmedStockSale(env, options = {}) {
  const stocks = options.stocks ?? [
    {
      articleId: options.articleId ?? "art-1",
      warehouseId: options.warehouseId ?? "wh-1",
      quantity: options.stock ?? dec("5"),
      ...(options.lotId === undefined ? {} : { lotId: options.lotId }),
      ...(options.arrivalOrder === undefined ? {} : { arrivalOrder: options.arrivalOrder }),
    },
  ];
  for (const entry of stocks) env.stock.seedStock(entry);
  const created = await SaleCommands.create(
    env.sales.saleWriter,
    saleDto({
      id: options.id ?? "sale-1",
      lines: options.lines ?? [productLine({ quantity: options.quantity ?? dec("3") })],
    }),
  );
  await env.transaction(() =>
    FulfillmentCommands.confirmSale(env.context, {
      saleId: created.id,
      expectedRevision: created.revision,
      ...(options.stockPolicy === undefined ? {} : { stockPolicy: options.stockPolicy }),
      ...(options.expiresAt === undefined ? {} : { expiresAt: options.expiresAt }),
    }),
  );
  return created;
}
