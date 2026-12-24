import { Decimal } from "@pazos-dev/money";

import { OutboxError } from "../../dist/index.js";
import { createFakeSales } from "./sales-fakes.mjs";
import { createFakeStock } from "./stock-fake.mjs";

const ZERO = Decimal.fromDecimal("0");

export function createFakeDeliveries(sales) {
  const deliveries = new Map();
  const delivered = new Map();

  const snapshot = () => ({
    deliveries: new Map(deliveries),
    delivered: new Map([...delivered.entries()].map(([key, value]) => [key, new Map(value)])),
  });
  const restore = (saved) => {
    deliveries.clear();
    for (const [key, value] of saved.deliveries) deliveries.set(key, value);
    delivered.clear();
    for (const [key, value] of saved.delivered) delivered.set(key, new Map(value));
  };

  const deliveryReader = {
    async findById(id) {
      return deliveries.get(id) ?? null;
    },
    async list(filter, after, limit) {
      return [...deliveries.values()]
        .filter((delivery) => (after === null ? true : delivery.id > after))
        .filter((delivery) =>
          filter.saleId === undefined ? true : delivery.saleId === filter.saleId,
        )
        .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .slice(0, limit);
    },
    async deliveredQuantities(saleId) {
      const totals = delivered.get(saleId) ?? new Map();
      return [...totals.entries()]
        .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([saleLineId, quantity]) => ({ saleLineId, quantity }));
    },
  };

  const deliveryWriter = {
    async insert(delivery) {
      const sale = await sales.saleReader.findById(delivery.saleId);
      if (sale === null) return { status: "saleNotFound" };
      if (sale.status !== "confirmed") {
        return { status: "saleNotConfirmed", saleStatus: sale.status };
      }
      const existing = deliveries.get(delivery.id);
      if (existing !== undefined) return { status: "idTaken", delivery: existing };

      const ordered = [...delivery.lines].toSorted((left, right) =>
        left.saleLineId < right.saleLineId ? -1 : left.saleLineId > right.saleLineId ? 1 : 0,
      );
      const totals = delivered.get(delivery.saleId) ?? new Map();
      const additions = [];
      for (const entry of ordered) {
        const saleLine = sale.lines.find((line) => line.lineId === entry.saleLineId);
        if (saleLine === undefined) {
          return { status: "saleLineNotFound", saleLineId: entry.saleLineId };
        }
        const already = totals.get(entry.saleLineId) ?? ZERO;
        const remaining = saleLine.quantity.subtract(already);
        if (entry.quantity.compare(remaining) > 0) {
          return {
            status: "overDelivery",
            saleLineId: entry.saleLineId,
            remaining,
            requested: entry.quantity,
          };
        }
        additions.push([entry.saleLineId, already.add(entry.quantity)]);
      }
      deliveries.set(delivery.id, delivery);
      for (const [saleLineId, total] of additions) totals.set(saleLineId, total);
      delivered.set(delivery.saleId, totals);
      return { status: "inserted" };
    },
  };

  return { deliveryReader, deliveryWriter, snapshot, restore, deliveries };
}

export function createFakeOutbox() {
  const messages = [];
  const snapshot = () => ({ messages: messages.map((entry) => ({ ...entry })) });
  const restore = (saved) => {
    messages.length = 0;
    for (const entry of saved.messages) messages.push(entry);
  };
  const outbox = {
    async enqueue(request) {
      const duplicate =
        messages.some((entry) => entry.id === request.id) ||
        messages.some(
          (entry) =>
            entry.topic === request.topic && entry.idempotencyKey === request.idempotencyKey,
        );
      if (duplicate) {
        throw OutboxError.duplicateMessage(request.topic, request.idempotencyKey);
      }
      messages.push({ ...request });
    },
    async addDelivery() {
      throw new Error("not implemented in fake");
    },
    async claim() {
      return [];
    },
    async renewLease() {
      return null;
    },
    async markDone() {
      return false;
    },
    async markFailed() {
      return null;
    },
    async requeue() {
      return 0;
    },
  };
  return { outbox, messages, snapshot, restore };
}

export function createFulfillmentEnvironment() {
  const sales = createFakeSales();
  const stock = createFakeStock();
  const fulfillment = createFakeDeliveries(sales);
  const outbox = createFakeOutbox();
  const context = {
    sales: sales.saleReader,
    saleWriter: sales.saleWriter,
    roundingPolicies: sales.roundingPolicies,
    deliveries: fulfillment.deliveryReader,
    deliveryWriter: fulfillment.deliveryWriter,
    stock,
    outbox: outbox.outbox,
    idempotency: sales.idempotency,
  };
  const snapshot = () => ({
    sales: sales.snapshot(),
    stock: stock.snapshot(),
    deliveries: fulfillment.snapshot(),
    outbox: outbox.snapshot(),
    idempotency: sales.idempotency.snapshot(),
  });
  const restore = (saved) => {
    sales.restore(saved.sales);
    stock.restore(saved.stock);
    fulfillment.restore(saved.deliveries);
    outbox.restore(saved.outbox);
    sales.idempotency.restore(saved.idempotency);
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
  return { sales, stock, fulfillment, outbox, context, snapshot, restore, transaction };
}
