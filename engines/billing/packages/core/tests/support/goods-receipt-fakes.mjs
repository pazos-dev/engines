import { Decimal } from "@pazos-dev/money";

import { OutboxError } from "../../dist/index.js";
import { createFakeOutbox } from "./fulfillment-fakes.mjs";
import { createFakePurchases } from "./purchase-fakes.mjs";
import { createFakeStock } from "./stock-fake.mjs";

const ZERO = Decimal.fromDecimal("0");

export function createFakeGoodsReceipts(purchases) {
  const receipts = new Map();
  const totals = new Map();

  const totalsFor = (purchaseId) => totals.get(purchaseId) ?? new Map();

  const snapshot = () => ({
    receipts: new Map(receipts),
    totals: new Map(
      [...totals.entries()].map(([purchaseId, lines]) => [purchaseId, new Map(lines)]),
    ),
  });
  const restore = (saved) => {
    receipts.clear();
    for (const [key, value] of saved.receipts) receipts.set(key, value);
    totals.clear();
    for (const [purchaseId, lines] of saved.totals) {
      totals.set(purchaseId, new Map(lines));
    }
  };

  const goodsReceiptReader = {
    async findById(id) {
      return receipts.get(id) ?? null;
    },
    async list(filter, after, limit) {
      return [...receipts.values()]
        .filter((receipt) => (after === null ? true : receipt.id > after))
        .filter((receipt) =>
          filter.purchaseId === undefined ? true : receipt.purchaseId === filter.purchaseId,
        )
        .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .slice(0, limit);
    },
    async receivedQuantities(purchaseId) {
      return [...totalsFor(purchaseId).entries()]
        .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([purchaseLineId, quantity]) => ({ purchaseLineId, quantity }));
    },
  };

  const goodsReceiptWriter = {
    async insert(receipt) {
      const purchase = await purchases.purchaseReader.findById(receipt.purchaseId);
      if (purchase === null) return { status: "purchaseNotFound" };
      if (purchase.status !== "confirmed") {
        return { status: "purchaseNotConfirmed", purchaseStatus: purchase.status };
      }
      const existing = receipts.get(receipt.id);
      if (existing !== undefined) return { status: "idTaken", receipt: existing };

      const ordered = [...receipt.lines].toSorted((left, right) =>
        left.purchaseLineId < right.purchaseLineId
          ? -1
          : left.purchaseLineId > right.purchaseLineId
            ? 1
            : 0,
      );
      const currentTotals = totalsFor(receipt.purchaseId);
      const additions = [];
      const previousReceived = [];
      for (const entry of ordered) {
        const purchaseLine = purchase.lines.find((line) => line.lineId === entry.purchaseLineId);
        if (purchaseLine === undefined) {
          return {
            status: "purchaseLineNotFound",
            purchaseLineId: entry.purchaseLineId,
          };
        }
        const previous = currentTotals.get(entry.purchaseLineId) ?? ZERO;
        const remaining = purchaseLine.quantity.subtract(previous);
        if (entry.quantity.compare(remaining) > 0) {
          return {
            status: "overReceipt",
            purchaseLineId: entry.purchaseLineId,
            remaining,
            requested: entry.quantity,
          };
        }
        previousReceived.push({ purchaseLineId: entry.purchaseLineId, quantity: previous });
        additions.push([entry.purchaseLineId, previous.add(entry.quantity)]);
      }
      receipts.set(receipt.id, receipt);
      for (const [purchaseLineId, total] of additions) currentTotals.set(purchaseLineId, total);
      totals.set(receipt.purchaseId, currentTotals);
      return { status: "inserted", previousReceived };
    },
  };

  return { goodsReceiptReader, goodsReceiptWriter, receipts, totals, snapshot, restore };
}

export function createGoodsReceiptEnvironment() {
  const purchases = createFakePurchases();
  const goodsReceipts = createFakeGoodsReceipts(purchases);
  const stock = createFakeStock();
  const outbox = createFakeOutbox();
  const context = {
    purchases: purchases.purchaseReader,
    goodsReceipts: goodsReceipts.goodsReceiptReader,
    goodsReceiptWriter: goodsReceipts.goodsReceiptWriter,
    stock,
    outbox: outbox.outbox,
  };
  const snapshot = () => ({
    purchases: purchases.snapshot(),
    goodsReceipts: goodsReceipts.snapshot(),
    stock: stock.snapshot(),
    outbox: outbox.snapshot(),
  });
  const restore = (saved) => {
    purchases.restore(saved.purchases);
    goodsReceipts.restore(saved.goodsReceipts);
    stock.restore(saved.stock);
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
  return { purchases, goodsReceipts, stock, outbox, context, snapshot, restore, transaction };
}

export { OutboxError };
