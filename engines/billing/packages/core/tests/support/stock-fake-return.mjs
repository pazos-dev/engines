import { StockError } from "../../dist/index.js";

import { PAIR_SEP, ZERO, pairKey, requireQuantity, requireText } from "./stock-fake-helpers.mjs";

function parseReturnRequest(request) {
  if (typeof request !== "object" || request === null) {
    throw StockError.invalidRequest("return request must be an object");
  }
  const reference = requireText(request.reference, "reference");
  const reason = requireText(request.reason, "reason");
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
    const destination = requireText(raw.destination, `items[${index}].destination`);
    const lineId =
      typeof raw.lineId === "string" && raw.lineId.trim() !== "" ? raw.lineId.trim() : null;
    return { articleId, warehouseId, quantity, destination, lineId };
  });
  const keys = items.map(
    (item) => `${reference}${PAIR_SEP}${item.lineId ?? pairKey(item.articleId, item.warehouseId)}`,
  );
  if (new Set(keys).size !== keys.length) {
    throw StockError.invalidRequest("return items must have unique movement identity");
  }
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
  const recorded = keys.filter((key) => request.state.movements.has(key)).length;
  if (recorded === keys.length) return { replay: true };
  if (recorded > 0) {
    throw StockError.consumptionConflict(`return ${reference} was partially recorded`);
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
  return { reference, reason, items, keys, lotsByPair };
}

export async function returnIntoStock(state, core, request) {
  const parsed = parseReturnRequest({ ...request, state });
  if (parsed.replay === true) return;
  const { reference, reason, items, keys, lotsByPair } = parsed;
  items.forEach((item, index) => {
    const pair = core.pairOf(item.articleId, item.warehouseId, true);
    const key = pairKey(item.articleId, item.warehouseId);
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
        const existing = pair.lots.get(selection.lotId);
        if (existing === undefined) {
          state.arrivalSeq += 1;
          pair.lots.set(selection.lotId, {
            lotId: selection.lotId,
            quantity: selection.quantity,
            arrival: state.arrivalSeq,
          });
        } else {
          existing.quantity = existing.quantity.add(selection.quantity);
        }
        allocations.push({ lotId: selection.lotId, quantity: selection.quantity });
      }
    } else {
      const existing = pair.lots.get("");
      if (existing === undefined) {
        state.arrivalSeq += 1;
        pair.lots.set("", {
          lotId: null,
          quantity: item.quantity,
          arrival: state.arrivalSeq,
        });
      } else {
        existing.quantity = existing.quantity.add(item.quantity);
      }
      allocations.push({ lotId: "", quantity: item.quantity });
    }
    state.movements.set(keys[index], {
      reference,
      direction: "customer",
      reason,
      destination: item.destination,
      articleId: item.articleId,
      warehouseId: item.warehouseId,
      allocations,
    });
  });
}

export async function returnOutOfStock(state, core, request) {
  const parsed = parseReturnRequest({ ...request, state });
  if (parsed.replay === true) return;
  const { reference, reason, items, keys, lotsByPair } = parsed;
  const plans = [];
  for (const item of items) {
    const key = pairKey(item.articleId, item.warehouseId);
    const { lots: pairLots, free } = core.freeByLot(item.articleId, item.warehouseId);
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
    plans.push({ item, key, allocations });
  }
  plans.forEach((plan, index) => {
    const pair = core.pairOf(plan.item.articleId, plan.item.warehouseId, true);
    for (const entry of plan.allocations) {
      const lot = pair.lots.get(entry.lotId);
      lot.quantity = lot.quantity.subtract(entry.quantity);
    }
    state.movements.set(keys[index], {
      reference,
      direction: "supplier",
      reason,
      destination: plan.item.destination,
      articleId: plan.item.articleId,
      warehouseId: plan.item.warehouseId,
      allocations: plan.allocations,
    });
  });
}
