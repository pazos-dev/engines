import { Decimal } from "@pazos-dev/money";
import { FulfillmentCommands, PurchaseCommands, SaleCommands } from "../../dist/index.js";

import { createFakeDeliveries, createFakeOutbox } from "./fulfillment-fakes.mjs";
import { productLine, saleDto } from "./fulfillment-fixtures.mjs";
import { createFakeGoodsReceipts } from "./goods-receipt-fakes.mjs";
import { receiptPurchaseLine } from "./goods-receipt-fixtures.mjs";
import { purchaseDto } from "./purchase-app-fixtures.mjs";
import { createFakePurchases } from "./purchase-fakes.mjs";
import { createFakeReturns } from "./returns-fakes.mjs";
import { createFakeSales } from "./sales-fakes.mjs";
import { createFakeStock } from "./stock-fake.mjs";

export function dec(text) {
  return Decimal.fromDecimal(text);
}

export function createReturnEnvironment() {
  const sales = createFakeSales();
  const purchases = createFakePurchases();
  const stock = createFakeStock();
  const fulfillment = createFakeDeliveries(sales);
  const goodsReceipts = createFakeGoodsReceipts(purchases);
  const returns = createFakeReturns({
    sales,
    purchases,
    deliveries: fulfillment,
    goodsReceipts,
  });
  const outbox = createFakeOutbox();
  const context = {
    sales: sales.saleReader,
    purchases: purchases.purchaseReader,
    deliveries: fulfillment.deliveryReader,
    goodsReceipts: goodsReceipts.goodsReceiptReader,
    returns: returns.returnReader,
    returnWriter: returns.returnWriter,
    stock,
    outbox: outbox.outbox,
  };
  const snapshot = () => ({
    sales: sales.snapshot(),
    purchases: purchases.snapshot(),
    stock: stock.snapshot(),
    deliveries: fulfillment.snapshot(),
    goodsReceipts: goodsReceipts.snapshot(),
    returns: returns.snapshot(),
    outbox: outbox.snapshot(),
  });
  const restore = (saved) => {
    sales.restore(saved.sales);
    purchases.restore(saved.purchases);
    stock.restore(saved.stock);
    fulfillment.restore(saved.deliveries);
    goodsReceipts.restore(saved.goodsReceipts);
    returns.restore(saved.returns);
    outbox.restore(saved.outbox);
  };
  const transaction = async (work) => {
    const saved = snapshot();
    try {
      return await work();
    } catch (error) {
      restore(saved);
      throw error;
    }
  };
  return {
    sales,
    purchases,
    stock,
    fulfillment,
    goodsReceipts,
    returns,
    outbox,
    context,
    snapshot,
    restore,
    transaction,
  };
}

export async function deliveredStockSale(env, options = {}) {
  for (const entry of options.stocks ?? [
    { articleId: "art-1", warehouseId: "wh-1", quantity: options.stock ?? dec("5") },
  ]) {
    env.stock.seedStock(entry);
  }
  const created = await SaleCommands.create(
    env.sales.saleWriter,
    saleDto({
      id: options.id ?? "sale-1",
      lines: [
        productLine({
          lineId: "l1",
          quantity: options.quantity ?? dec("3"),
        }),
      ],
    }),
  );
  await env.transaction(() =>
    FulfillmentCommands.confirmSale(
      {
        sales: env.sales.saleReader,
        saleWriter: env.sales.saleWriter,
        roundingPolicies: env.sales.roundingPolicies,
        stock: env.stock,
      },
      {
        saleId: created.id,
        expectedRevision: created.revision,
        stockPolicy: "reserve",
      },
    ),
  );
  const deliveryId = options.deliveryId ?? "del-1";
  await env.transaction(() =>
    FulfillmentCommands.registerDelivery(
      {
        sales: env.sales.saleReader,
        saleWriter: env.sales.saleWriter,
        roundingPolicies: env.sales.roundingPolicies,
        deliveries: env.fulfillment.deliveryReader,
        deliveryWriter: env.fulfillment.deliveryWriter,
        stock: env.stock,
        outbox: env.outbox.outbox,
        idempotency: env.sales.idempotency,
      },
      created.id,
      {
        id: deliveryId,
        lines: [
          {
            saleLineId: "l1",
            quantity: options.delivered ?? options.quantity ?? dec("3"),
            warehouseId: "wh-1",
          },
        ],
      },
    ),
  );
  return created;
}

export async function receivedPurchase(env, options = {}) {
  const created = await PurchaseCommands.create(
    env.purchases.purchaseWriter,
    purchaseDto({
      id: options.id ?? "purchase-1",
      lines: [
        receiptPurchaseLine(options.price ?? "10.00", {
          lineId: "l1",
          quantity: options.quantity ?? dec("3"),
          ...(options.taxes === undefined ? {} : { taxes: options.taxes }),
        }),
      ],
      ...(options.costComponents === undefined ? {} : { costComponents: options.costComponents }),
    }),
  );
  await env.transaction(() =>
    PurchaseCommands.confirm(env.purchases.purchaseReader, env.purchases.purchaseWriter, null, {
      purchaseId: created.id,
      expectedRevision: created.revision,
    }),
  );
  await env.transaction(() =>
    FulfillmentCommands.registerGoodsReceipt(
      {
        purchases: env.purchases.purchaseReader,
        goodsReceipts: env.goodsReceipts.goodsReceiptReader,
        goodsReceiptWriter: env.goodsReceipts.goodsReceiptWriter,
        stock: env.stock,
        outbox: env.outbox.outbox,
      },
      created.id,
      {
        id: options.receiptId ?? "gr-1",
        lines: [
          {
            purchaseLineId: "l1",
            quantity: options.received ?? options.quantity ?? dec("3"),
            warehouseId: "wh-1",
          },
        ],
      },
    ),
  );
  return created;
}

export function returnInput(overrides = {}) {
  return {
    id: overrides.id ?? "ret-1",
    direction: overrides.direction ?? "customer",
    ...(overrides.saleId === undefined && (overrides.direction ?? "customer") === "customer"
      ? { saleId: "sale-1" }
      : overrides.saleId === undefined
        ? {}
        : { saleId: overrides.saleId }),
    ...(overrides.purchaseId === undefined && overrides.direction === "supplier"
      ? { purchaseId: "purchase-1" }
      : overrides.purchaseId === undefined
        ? {}
        : { purchaseId: overrides.purchaseId }),
    reason: overrides.reason ?? "damaged",
    actorId: overrides.actorId ?? "actor-1",
    ...(overrides.occurredAt === undefined ? {} : { occurredAt: overrides.occurredAt }),
    lines: overrides.lines ?? [
      {
        sourceLineId: overrides.sourceLineId ?? "l1",
        quantity: overrides.quantity ?? dec("1"),
        warehouseId: overrides.warehouseId ?? "wh-1",
        destination: overrides.destination ?? "quarantine",
        ...(overrides.lots === undefined ? {} : { lots: overrides.lots }),
      },
    ],
  };
}
