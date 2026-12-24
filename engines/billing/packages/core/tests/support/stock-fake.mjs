import { StockError } from "../../dist/index.js";

import { consumeFromState } from "./stock-fake-consume.mjs";
import { returnIntoStock, returnOutOfStock } from "./stock-fake-return.mjs";
import {
  PAIR_SEP,
  ZERO,
  cloneState,
  createStockCore,
  pairKey,
  requireDate,
  requirePositiveItems,
  requireQuantity,
  requireText,
} from "./stock-fake-helpers.mjs";

/** Doble funcional fiel de Inventory: reservas por par, disponible fisica - abiertas, lotes FIFO. */
export function createFakeStock() {
  const state = {
    arrivalSeq: 0,
    pairs: new Map(),
    reservations: new Map(),
    movements: new Map(),
  };
  const core = createStockCore(state);
  let externalSeq = 0;

  const stock = {
    async reserve(request) {
      if (typeof request !== "object" || request === null) {
        throw StockError.invalidRequest("reserve request must be an object");
      }
      const reference = requireText(request.reference, "reference");
      const items = requirePositiveItems(request.items);
      const expiresAt =
        request.expiresAt === undefined || request.expiresAt === null
          ? null
          : requireDate(request.expiresAt, "expiresAt");
      const planned = [];
      for (const item of items) {
        const id = `${reference}${PAIR_SEP}${pairKey(item.articleId, item.warehouseId)}`;
        const existing = state.reservations.get(id);
        if (existing !== undefined) {
          planned.push({ existing });
          continue;
        }
        const available = core.availableOf(item.articleId, item.warehouseId);
        if (item.quantity.compare(available) > 0) {
          throw StockError.insufficientAvailableStock(
            item.articleId,
            item.warehouseId,
            available,
            item.quantity,
          );
        }
        planned.push({ id, item });
      }
      for (const entry of planned) {
        if (entry.existing !== undefined) continue;
        state.reservations.set(entry.id, {
          id: entry.id,
          reference,
          articleId: entry.item.articleId,
          warehouseId: entry.item.warehouseId,
          quantity: entry.item.quantity,
          remaining: entry.item.quantity,
          status: "active",
          expiresAt,
        });
      }
    },

    async confirm(request) {
      const reference = requireText(request?.reference, "reference");
      const matching = [...state.reservations.values()].filter(
        (entry) => entry.reference === reference,
      );
      if (matching.length === 0) {
        throw StockError.invalidTransition(`no reservations exist for reference ${reference}`);
      }
      for (const entry of matching) {
        if (entry.status !== "active" && entry.status !== "confirmed") {
          throw StockError.invalidTransition(
            `reservation ${entry.id} cannot move from ${entry.status} to confirmed`,
          );
        }
      }
      for (const entry of matching) entry.status = "confirmed";
    },

    async release(request) {
      const reference = requireText(request?.reference, "reference");
      const matching = [...state.reservations.values()].filter(
        (entry) => entry.reference === reference,
      );
      for (const entry of matching) {
        if (entry.status === "released") continue;
        if (entry.status !== "active" && entry.status !== "confirmed") {
          throw StockError.invalidTransition(
            `reservation ${entry.id} cannot move from ${entry.status} to released`,
          );
        }
      }
      for (const entry of matching) {
        if (entry.status === "released") continue;
        entry.status = "released";
        entry.remaining = ZERO;
      }
    },

    async consume(request) {
      await consumeFromState(state, core, request);
    },

    async returnCustomer(request) {
      await returnIntoStock(state, core, request);
    },

    async returnSupplier(request) {
      await returnOutOfStock(state, core, request);
    },

    async receive(request) {
      if (typeof request !== "object" || request === null) {
        throw StockError.invalidRequest("receive request must be an object");
      }
      const reference = requireText(request.reference, "reference");
      if (!Array.isArray(request.items) || request.items.length === 0) {
        throw StockError.invalidRequest("items must be a non-empty array");
      }
      const items = request.items.map((raw, index) => {
        if (typeof raw !== "object" || raw === null) {
          throw StockError.invalidRequest(`items[${index}] must be an object`);
        }
        const articleId = requireText(raw.articleId, `items[${index}].articleId`);
        const warehouseId = requireText(raw.warehouseId, `items[${index}].warehouseId`);
        const quantity = requireQuantity(raw.quantity, `items[${index}].quantity`);
        const lineId =
          typeof raw.lineId === "string" && raw.lineId.trim() !== "" ? raw.lineId.trim() : null;
        const lotId =
          typeof raw.lotId === "string" && raw.lotId.trim() !== "" ? raw.lotId.trim() : null;
        return { articleId, warehouseId, quantity, lineId, lotId };
      });
      const keys = items.map(
        (item) =>
          `${reference}${PAIR_SEP}in${PAIR_SEP}${item.lineId ?? pairKey(item.articleId, item.warehouseId)}${PAIR_SEP}${item.lotId ?? ""}`,
      );
      if (new Set(keys).size !== keys.length) {
        throw StockError.invalidRequest("receive items must have unique movement identity");
      }
      const recorded = keys.filter((key) => state.movements.has(key)).length;
      if (recorded === keys.length) return;
      if (recorded > 0) {
        throw StockError.consumptionConflict(`receive ${reference} was partially recorded`);
      }
      items.forEach((item, index) => {
        const pair = core.pairOf(item.articleId, item.warehouseId, true);
        const lotKey = item.lotId ?? "";
        const existing = pair.lots.get(lotKey);
        if (existing === undefined) {
          state.arrivalSeq += 1;
          pair.lots.set(lotKey, {
            lotId: item.lotId,
            quantity: item.quantity,
            arrival: state.arrivalSeq,
          });
        } else {
          existing.quantity = existing.quantity.add(item.quantity);
        }
        state.movements.set(keys[index], {
          reference,
          articleId: item.articleId,
          warehouseId: item.warehouseId,
          allocations: [{ lotId: lotKey, quantity: item.quantity }],
        });
      });
    },

    async sweepExpired(now) {
      const instant = requireDate(now, "now");
      const expired = [];
      for (const entry of state.reservations.values()) {
        if (
          entry.status === "active" &&
          entry.expiresAt !== null &&
          entry.expiresAt.getTime() <= instant.getTime()
        ) {
          entry.status = "expired";
          expired.push(entry.id);
        }
      }
      return expired.toSorted();
    },

    async consumeExternally({ reference, articleId, warehouseId, quantity, lineId }) {
      externalSeq += 1;
      const resolvedReference = requireText(reference, "reference");
      return stock.consume({
        reference: resolvedReference,
        reservationReference: resolvedReference,
        items: [
          {
            articleId,
            warehouseId,
            quantity: requireQuantity(quantity),
            lineId: lineId ?? `external-${String(externalSeq)}`,
          },
        ],
      });
    },

    seedStock({ articleId, warehouseId, quantity, lotId = null, arrivalOrder }) {
      const resolvedArticle = requireText(articleId, "articleId");
      const resolvedWarehouse = requireText(warehouseId, "warehouseId");
      const resolvedQuantity = requireQuantity(quantity);
      const pair = core.pairOf(resolvedArticle, resolvedWarehouse, true);
      const lotKey = lotId ?? "";
      const existing = pair.lots.get(lotKey);
      if (existing !== undefined) {
        existing.quantity = existing.quantity.add(resolvedQuantity);
        return;
      }
      if (arrivalOrder === undefined) state.arrivalSeq += 1;
      else state.arrivalSeq = Math.max(state.arrivalSeq, arrivalOrder);
      pair.lots.set(lotKey, {
        lotId,
        quantity: resolvedQuantity,
        arrival: arrivalOrder ?? state.arrivalSeq,
      });
    },

    reservationsFor(reference) {
      return [...state.reservations.values()]
        .filter((entry) => entry.reference === reference)
        .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    },

    available(articleId, warehouseId) {
      return core.availableOf(articleId, warehouseId);
    },

    physical(articleId, warehouseId) {
      return core.physicalOf(articleId, warehouseId);
    },

    lots(articleId, warehouseId) {
      const pair = core.pairOf(articleId, warehouseId);
      return core.orderedLots(pair).map((lot) => ({ lotId: lot.lotId, quantity: lot.quantity }));
    },

    movements() {
      return [...state.movements.entries()].map(([key, value]) => ({ key, ...value }));
    },

    snapshot() {
      return cloneState(state);
    },

    restore(snapshot) {
      const restored = cloneState(snapshot);
      state.arrivalSeq = restored.arrivalSeq;
      state.pairs = restored.pairs;
      state.reservations = restored.reservations;
      state.movements = restored.movements;
    },
  };

  return stock;
}
