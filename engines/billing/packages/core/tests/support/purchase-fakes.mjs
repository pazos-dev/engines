import { PurchaseError, QuoteError } from "../../dist/index.js";

export function createFakePurchases() {
  const purchases = new Map();
  const purchasesByQuote = new Map();
  const stats = { purchaseInserts: 0 };

  const purchaseReader = {
    async findById(id) {
      return purchases.get(id) ?? null;
    },
    async findByQuoteId(quoteId) {
      const id = purchasesByQuote.get(quoteId);
      return id === undefined ? null : (purchases.get(id) ?? null);
    },
    async list(filter, after, limit) {
      return [...purchases.values()]
        .filter((purchase) => (after === null ? true : purchase.id > after))
        .filter((purchase) =>
          filter.status === undefined ? true : purchase.status === filter.status,
        )
        .filter((purchase) =>
          filter.partyId === undefined ? true : purchase.counterparty.partyId === filter.partyId,
        )
        .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .slice(0, limit);
    },
  };

  const purchaseWriter = {
    async insert(purchase) {
      stats.purchaseInserts += 1;
      if (purchase.quoteId !== null && purchasesByQuote.has(purchase.quoteId)) {
        return {
          status: "quoteAlreadyConverted",
          purchaseId: purchasesByQuote.get(purchase.quoteId),
        };
      }
      if (purchases.has(purchase.id)) return { status: "idTaken" };
      purchases.set(purchase.id, purchase);
      if (purchase.quoteId !== null) purchasesByQuote.set(purchase.quoteId, purchase.id);
      return { status: "inserted" };
    },
    async update(purchase, expectedRevision) {
      const current = purchases.get(purchase.id);
      if (current === undefined) return "notFound";
      if (current.revision !== expectedRevision) return "revisionConflict";
      purchases.set(purchase.id, purchase);
      return "updated";
    },
  };

  const snapshot = () => ({
    purchases: new Map(purchases),
    purchasesByQuote: new Map(purchasesByQuote),
  });
  const restore = (saved) => {
    purchases.clear();
    for (const [key, value] of saved.purchases) purchases.set(key, value);
    purchasesByQuote.clear();
    for (const [key, value] of saved.purchasesByQuote) purchasesByQuote.set(key, value);
  };

  return { purchaseReader, purchaseWriter, stats, purchases, snapshot, restore };
}

export { PurchaseError, QuoteError };
