import { StockError } from "../../dist/index.js";

import {
  PAIR_SEP,
  ZERO,
  pairKey,
  requirePositiveItems,
  requireQuantity,
  requireText,
} from "./stock-fake-helpers.mjs";

/** Consume existencias aplicando la maquina de reservas y el reparto FIFO o explicito. */
export async function consumeFromState(state, core, request) {
  if (typeof request !== "object" || request === null) {
    throw StockError.invalidRequest("consume request must be an object");
  }
  const reference = requireText(request.reference, "reference");
  const items = requirePositiveItems(request.items);
  const reservationReference =
    request.reservationReference === undefined || request.reservationReference === null
      ? null
      : requireText(request.reservationReference, "reservationReference");
  const rawLots = request.lots ?? [];
  if (!Array.isArray(rawLots)) {
    throw StockError.invalidRequest("lots must be an array when present");
  }
  const lots = rawLots.map((entry, index) => {
    if (typeof entry !== "object" || entry === null) {
      throw StockError.invalidRequest(`lots[${index}] must be an object`);
    }
    return {
      articleId: requireText(entry.articleId, `lots[${index}].articleId`),
      warehouseId: requireText(entry.warehouseId, `lots[${index}].warehouseId`),
      lotId: requireText(entry.lotId, `lots[${index}].lotId`),
      quantity: requireQuantity(entry.quantity, `lots[${index}].quantity`),
    };
  });

  const movementKeys = items.map((item, index) => {
    const rawLine = request.items[index].lineId;
    const lineId =
      typeof rawLine === "string" && rawLine.trim() !== ""
        ? rawLine.trim()
        : pairKey(item.articleId, item.warehouseId);
    return `${reference}${PAIR_SEP}${lineId}`;
  });
  if (new Set(movementKeys).size !== movementKeys.length) {
    throw StockError.invalidRequest("consume items must have unique movement keys");
  }
  const recorded = movementKeys.filter((key) => state.movements.has(key)).length;
  if (recorded === movementKeys.length) return;
  if (recorded > 0) {
    throw StockError.consumptionConflict(
      `movement ${reference} was partially recorded and cannot be replayed`,
    );
  }

  const lotsByPair = new Map();
  for (const lot of lots) {
    const key = pairKey(lot.articleId, lot.warehouseId);
    const list = lotsByPair.get(key) ?? [];
    if (list.some((entry) => entry.lotId === lot.lotId)) {
      throw StockError.invalidRequest(`duplicate explicit lot ${lot.lotId} for pair`);
    }
    list.push(lot);
    lotsByPair.set(key, list);
  }

  const plans = [];
  for (const item of items) {
    const key = pairKey(item.articleId, item.warehouseId);
    const selectionReference = reservationReference ?? reference;
    const candidates = core.openReservationsOf(
      item.articleId,
      item.warehouseId,
      selectionReference,
    );
    if (candidates.length > 1) {
      throw StockError.ambiguousSelection(
        selectionReference,
        item.articleId,
        item.warehouseId,
        candidates.length,
      );
    }
    const candidate = candidates[0] ?? null;
    if (candidate !== null) {
      if (item.quantity.compare(candidate.remaining) > 0) {
        throw StockError.insufficientAvailableStock(
          item.articleId,
          item.warehouseId,
          candidate.remaining,
          item.quantity,
        );
      }
    } else {
      const available = core.availableOf(item.articleId, item.warehouseId);
      if (item.quantity.compare(available) > 0) {
        throw StockError.insufficientAvailableStock(
          item.articleId,
          item.warehouseId,
          available,
          item.quantity,
        );
      }
    }

    const override =
      candidate === null
        ? null
        : { id: candidate.id, remaining: candidate.remaining.subtract(item.quantity) };
    const { lots: pairLots, free } = core.freeByLot(item.articleId, item.warehouseId, override);
    const explicit = lotsByPair.get(key) ?? [];
    const allocations = [];
    if (explicit.length > 0) {
      const explicitTotal = explicit.reduce((sum, entry) => sum.add(entry.quantity), ZERO);
      if (!explicitTotal.equals(item.quantity)) {
        throw StockError.invalidRequest(
          `explicit lots for ${item.articleId} in ${item.warehouseId} must cover the requested quantity`,
        );
      }
      for (const selection of explicit) {
        const availableLot = free.get(selection.lotId) ?? ZERO;
        if (selection.quantity.compare(availableLot) > 0) {
          throw StockError.insufficientStock(
            item.articleId,
            item.warehouseId,
            availableLot,
            selection.quantity,
            selection.lotId,
          );
        }
        allocations.push({ lotId: selection.lotId, quantity: selection.quantity });
      }
    } else {
      let remaining = item.quantity;
      for (const lot of pairLots) {
        if (remaining.compare(ZERO) === 0) break;
        const lotId = lot.lotId ?? "";
        const available = free.get(lotId) ?? ZERO;
        const taken = available.compare(remaining) >= 0 ? remaining : available;
        if (taken.compare(ZERO) > 0) {
          allocations.push({ lotId, quantity: taken });
          remaining = remaining.subtract(taken);
        }
      }
      if (remaining.compare(ZERO) > 0) {
        throw StockError.insufficientStock(
          item.articleId,
          item.warehouseId,
          item.quantity.subtract(remaining),
          item.quantity,
        );
      }
    }
    plans.push({ item, key, candidate, allocations });
  }

  plans.forEach((plan, index) => {
    const pair = core.pairOf(plan.item.articleId, plan.item.warehouseId, true);
    if (plan.candidate !== null) {
      plan.candidate.remaining = plan.candidate.remaining.subtract(plan.item.quantity);
      if (plan.candidate.remaining.compare(ZERO) === 0) plan.candidate.status = "consumed";
    }
    for (const entry of plan.allocations) {
      const lot = pair.lots.get(entry.lotId);
      lot.quantity = lot.quantity.subtract(entry.quantity);
    }
    state.movements.set(movementKeys[index], {
      reference,
      articleId: plan.item.articleId,
      warehouseId: plan.item.warehouseId,
      allocations: plan.allocations,
    });
  });
}
