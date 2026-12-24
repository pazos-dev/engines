import { Decimal } from "@pazos-dev/money";

const ZERO = Decimal.fromDecimal("0");

function totalKey(direction, sourceId) {
  return `${direction}\u0000${sourceId}`;
}

export function createFakeReturns({ sales, purchases, deliveries, goodsReceipts }) {
  const records = new Map();
  const totals = new Map();

  const totalsFor = (direction, sourceId) => totals.get(totalKey(direction, sourceId)) ?? new Map();

  const snapshot = () => ({
    records: new Map(records),
    totals: new Map([...totals.entries()].map(([key, lines]) => [key, new Map(lines)])),
  });
  const restore = (saved) => {
    records.clear();
    for (const [key, value] of saved.records) records.set(key, value);
    totals.clear();
    for (const [key, lines] of saved.totals) totals.set(key, new Map(lines));
  };

  const returnReader = {
    async findById(id) {
      return records.get(id) ?? null;
    },
    async list(filter, after, limit) {
      return [...records.values()]
        .filter((entry) => (after === null ? true : entry.id > after))
        .filter((entry) =>
          filter.direction === undefined ? true : entry.direction === filter.direction,
        )
        .filter((entry) => (filter.saleId === undefined ? true : entry.saleId === filter.saleId))
        .filter((entry) =>
          filter.purchaseId === undefined ? true : entry.purchaseId === filter.purchaseId,
        )
        .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .slice(0, limit);
    },
    async returnedQuantities(direction, sourceId) {
      const lines = totals.get(totalKey(direction, sourceId));
      if (lines === undefined) return [];
      return [...lines.entries()]
        .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([sourceLineId, quantity]) => ({ sourceLineId, quantity }));
    },
  };

  const returnWriter = {
    async insert(entry) {
      const sourceId = entry.direction === "customer" ? entry.saleId : entry.purchaseId;
      if (entry.direction === "customer") {
        const sale = await sales.saleReader.findById(entry.saleId);
        if (sale === null) return { status: "saleNotFound" };
        if (sale.status !== "confirmed") {
          return { status: "saleNotConfirmed", saleStatus: sale.status };
        }
      } else {
        const purchase = await purchases.purchaseReader.findById(entry.purchaseId);
        if (purchase === null) return { status: "purchaseNotFound" };
        if (purchase.status !== "confirmed") {
          return { status: "purchaseNotConfirmed", purchaseStatus: purchase.status };
        }
      }
      const existing = records.get(entry.id);
      if (existing !== undefined) return { status: "idTaken", return: existing };
      const sourceLines =
        entry.direction === "customer"
          ? (await sales.saleReader.findById(entry.saleId)).lines
          : (await purchases.purchaseReader.findById(entry.purchaseId)).lines;
      const base =
        entry.direction === "customer"
          ? await deliveries.deliveryReader.deliveredQuantities(entry.saleId)
          : await goodsReceipts.goodsReceiptReader.receivedQuantities(entry.purchaseId);
      const baseMap = new Map(
        base.map((item) => [
          item.sourceLineId ?? item.saleLineId ?? item.purchaseLineId,
          item.quantity,
        ]),
      );
      const current = totalsFor(entry.direction, sourceId);
      const ordered = [...entry.lines].toSorted((left, right) =>
        left.sourceLineId < right.sourceLineId
          ? -1
          : left.sourceLineId > right.sourceLineId
            ? 1
            : 0,
      );
      const additions = [];
      for (const line of ordered) {
        if (!sourceLines.some((source) => source.lineId === line.sourceLineId)) {
          return { status: "sourceLineNotFound", sourceLineId: line.sourceLineId };
        }
        const delivered = baseMap.get(line.sourceLineId) ?? ZERO;
        const already = current.get(line.sourceLineId) ?? ZERO;
        const remaining = delivered.subtract(already);
        if (line.quantity.compare(remaining) > 0) {
          return {
            status: "overReturn",
            sourceLineId: line.sourceLineId,
            remaining,
            requested: line.quantity,
          };
        }
        additions.push([line.sourceLineId, already.add(line.quantity)]);
      }
      records.set(entry.id, entry);
      for (const [lineId, total] of additions) current.set(lineId, total);
      totals.set(totalKey(entry.direction, sourceId), current);
      return { status: "inserted" };
    },
  };

  return { returnReader, returnWriter, records, totals, snapshot, restore };
}
