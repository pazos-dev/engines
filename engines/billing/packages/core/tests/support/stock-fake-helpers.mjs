import { Decimal } from "@pazos-dev/money";

import { StockError } from "../../dist/index.js";

export const ZERO = Decimal.fromDecimal("0");
export const PAIR_SEP = "\u0000";

export function pairKey(articleId, warehouseId) {
  return `${articleId}${PAIR_SEP}${warehouseId}`;
}

export function requireText(value, field) {
  if (typeof value !== "string" || value.trim() === "") {
    throw StockError.invalidRequest(`${field} must be a non-empty string`);
  }
  return value.trim();
}

export function requireQuantity(value, field = "quantity") {
  if (!(value instanceof Decimal)) {
    throw StockError.invalidRequest(`${field} must be a Decimal`);
  }
  if (value.compare(ZERO) <= 0) {
    throw StockError.invalidRequest(`${field} must be a positive integer`);
  }
  const divisor = 10n ** BigInt(value.scale);
  if (value.coefficient % divisor !== 0n) {
    throw StockError.invalidRequest(`${field} must be a positive integer`);
  }
  return value;
}

export function requirePositiveItems(items, field = "items") {
  if (!Array.isArray(items) || items.length === 0) {
    throw StockError.invalidRequest(`${field} must be a non-empty array`);
  }
  const seen = new Set();
  return items.map((item, index) => {
    if (typeof item !== "object" || item === null) {
      throw StockError.invalidRequest(`${field}[${index}] must be an object`);
    }
    const articleId = requireText(item.articleId, `${field}[${index}].articleId`);
    const warehouseId = requireText(item.warehouseId, `${field}[${index}].warehouseId`);
    const quantity = requireQuantity(item.quantity, `${field}[${index}].quantity`);
    const key = pairKey(articleId, warehouseId);
    if (seen.has(key)) {
      throw StockError.invalidRequest(`duplicate article and warehouse pair in ${field}`);
    }
    seen.add(key);
    return { articleId, warehouseId, quantity };
  });
}

export function requireDate(value, field) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw StockError.invalidRequest(`${field} must be a valid Date`);
  }
  return new Date(value.getTime());
}

export function cloneState(state) {
  return {
    arrivalSeq: state.arrivalSeq,
    pairs: new Map(
      [...state.pairs.entries()].map(([key, pair]) => [
        key,
        {
          articleId: pair.articleId,
          warehouseId: pair.warehouseId,
          lots: new Map(
            [...pair.lots.entries()].map(([lotKey, lot]) => [
              lotKey,
              { ...lot, quantity: lot.quantity },
            ]),
          ),
        },
      ]),
    ),
    reservations: new Map(
      [...state.reservations.entries()].map(([id, reservation]) => [
        id,
        {
          ...reservation,
          expiresAt:
            reservation.expiresAt === null ? null : new Date(reservation.expiresAt.getTime()),
        },
      ]),
    ),
    movements: new Map(
      [...state.movements.entries()].map(([key, movement]) => [
        key,
        {
          ...movement,
          allocations: movement.allocations.map((entry) => ({ ...entry })),
        },
      ]),
    ),
  };
}

export function createStockCore(state) {
  const pairOf = (articleId, warehouseId, create = false) => {
    const key = pairKey(articleId, warehouseId);
    let pair = state.pairs.get(key);
    if (pair === undefined && create) {
      pair = { articleId, warehouseId, lots: new Map() };
      state.pairs.set(key, pair);
    }
    return pair;
  };

  const orderedLots = (pair) => {
    if (pair === undefined) return [];
    return [...pair.lots.values()].toSorted((left, right) => {
      if (left.arrival !== right.arrival) return left.arrival - right.arrival;
      const leftId = left.lotId ?? "";
      const rightId = right.lotId ?? "";
      return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
    });
  };

  const physicalOf = (articleId, warehouseId) => {
    const pair = pairOf(articleId, warehouseId);
    if (pair === undefined) return ZERO;
    let total = ZERO;
    for (const lot of pair.lots.values()) total = total.add(lot.quantity);
    return total;
  };

  const openReservationsOf = (articleId, warehouseId, reference = null) =>
    [...state.reservations.values()].filter(
      (entry) =>
        (entry.status === "active" || entry.status === "confirmed") &&
        entry.articleId === articleId &&
        entry.warehouseId === warehouseId &&
        (reference === null || entry.reference === reference),
    );

  const reservedOf = (articleId, warehouseId) =>
    openReservationsOf(articleId, warehouseId).reduce(
      (sum, entry) => sum.add(entry.remaining),
      ZERO,
    );

  const availableOf = (articleId, warehouseId) =>
    physicalOf(articleId, warehouseId).subtract(reservedOf(articleId, warehouseId));

  const freeByLot = (articleId, warehouseId, override = null) => {
    const pair = pairOf(articleId, warehouseId);
    const lots = orderedLots(pair);
    const reservedTotal = [...state.reservations.values()]
      .filter(
        (entry) =>
          (entry.status === "active" || entry.status === "confirmed") &&
          entry.articleId === articleId &&
          entry.warehouseId === warehouseId,
      )
      .reduce((sum, entry) => {
        const remaining =
          override !== null && entry.id === override.id ? override.remaining : entry.remaining;
        return sum.add(remaining);
      }, ZERO);
    let pendingReserved = reservedTotal;
    const free = new Map();
    for (const lot of lots) {
      const committed = pendingReserved.compare(lot.quantity) >= 0 ? lot.quantity : pendingReserved;
      pendingReserved = pendingReserved.subtract(committed);
      free.set(lot.lotId ?? "", lot.quantity.subtract(committed));
    }
    return { lots, free };
  };

  return {
    pairOf,
    orderedLots,
    physicalOf,
    openReservationsOf,
    reservedOf,
    availableOf,
    freeByLot,
  };
}
