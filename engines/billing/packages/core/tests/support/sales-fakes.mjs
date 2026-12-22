import { IdempotencyError, QuoteError } from "../../dist/index.js";

export function createFakeSales() {
  const quotes = new Map();
  const revisions = new Map();
  const sales = new Map();
  const salesByQuote = new Map();
  const stats = { quoteInserts: 0, saleInserts: 0, quoteRevises: 0 };

  const quoteReader = {
    async findById(id) {
      return quotes.get(id) ?? null;
    },
    async list(filter, after, limit) {
      return [...quotes.values()]
        .filter((quote) => (after === null ? true : quote.id > after))
        .filter((quote) =>
          filter.direction === undefined ? true : quote.direction === filter.direction,
        )
        .filter((quote) => (filter.status === undefined ? true : quote.status === filter.status))
        .filter((quote) =>
          filter.partyId === undefined ? true : quote.counterparty.partyId === filter.partyId,
        )
        .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .slice(0, limit);
    },
    async findRevision(id, revision) {
      return revisions.get(id)?.get(revision) ?? null;
    },
    async listRevisions(id) {
      return [...(revisions.get(id)?.values() ?? [])].toSorted(
        (left, right) => left.revision - right.revision,
      );
    },
  };

  const quoteWriter = {
    async insert(quote) {
      stats.quoteInserts += 1;
      if (quotes.has(quote.id)) throw QuoteError.alreadyExists(quote.id);
      quotes.set(quote.id, quote);
    },
    async update(quote, expectedRevision) {
      const current = quotes.get(quote.id);
      if (current === undefined) return "notFound";
      if (current.revision !== expectedRevision) return "revisionConflict";
      quotes.set(quote.id, quote);
      return "updated";
    },
    async archiveRevision(quote) {
      stats.quoteRevises += 1;
      const byRevision = revisions.get(quote.id) ?? new Map();
      if (!byRevision.has(quote.revision)) byRevision.set(quote.revision, quote);
      revisions.set(quote.id, byRevision);
    },
  };

  const saleReader = {
    async findById(id) {
      return sales.get(id) ?? null;
    },
    async findByQuoteId(quoteId) {
      const id = salesByQuote.get(quoteId);
      return id === undefined ? null : (sales.get(id) ?? null);
    },
    async list(filter, after, limit) {
      return [...sales.values()]
        .filter((sale) => (after === null ? true : sale.id > after))
        .filter((sale) => (filter.status === undefined ? true : sale.status === filter.status))
        .filter((sale) =>
          filter.partyId === undefined ? true : sale.counterparty.partyId === filter.partyId,
        )
        .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .slice(0, limit);
    },
  };

  const saleWriter = {
    async insert(sale) {
      stats.saleInserts += 1;
      if (sale.quoteId !== null && salesByQuote.has(sale.quoteId)) {
        return { status: "quoteAlreadyConverted", saleId: salesByQuote.get(sale.quoteId) };
      }
      if (sales.has(sale.id)) return { status: "idTaken" };
      sales.set(sale.id, sale);
      if (sale.quoteId !== null) salesByQuote.set(sale.quoteId, sale.id);
      return { status: "inserted" };
    },
    async update(sale, expectedRevision) {
      const current = sales.get(sale.id);
      if (current === undefined) return "notFound";
      if (current.revision !== expectedRevision) return "revisionConflict";
      sales.set(sale.id, sale);
      return "updated";
    },
  };

  const idempotency = createFakeIdempotency();
  const roundingPolicies = createFakePolicies();
  const snapshot = () => ({
    quotes: new Map(quotes),
    revisions: new Map([...revisions].map(([key, value]) => [key, new Map(value)])),
    sales: new Map(sales),
    salesByQuote: new Map(salesByQuote),
    stats: { ...stats },
  });
  const restore = (saved) => {
    quotes.clear();
    for (const [key, value] of saved.quotes) quotes.set(key, value);
    revisions.clear();
    for (const [key, value] of saved.revisions) revisions.set(key, new Map(value));
    sales.clear();
    for (const [key, value] of saved.sales) sales.set(key, value);
    salesByQuote.clear();
    for (const [key, value] of saved.salesByQuote) salesByQuote.set(key, value);
    Object.assign(stats, saved.stats);
  };
  return {
    quoteReader,
    quoteWriter,
    saleReader,
    saleWriter,
    idempotency,
    roundingPolicies,
    stats,
    quotes,
    sales,
    revisions,
    snapshot,
    restore,
  };
}

export function createFakeIdempotency() {
  const records = new Map();
  let sequence = 0;
  const keyOf = (parts) => `${parts.scope}\u0000${parts.operation}\u0000${parts.key}`;
  const snapshot = () => ({
    records: new Map([...records].map(([key, value]) => [key, { ...value }])),
    sequence,
  });
  const restore = (saved) => {
    records.clear();
    for (const [key, value] of saved.records) records.set(key, { ...value });
    sequence = saved.sequence;
  };
  return {
    snapshot,
    restore,
    async claim(request) {
      const key = keyOf(request);
      const known = records.get(key);
      if (known === undefined) {
        sequence += 1;
        const claimId = `claim-${sequence}`;
        records.set(key, {
          fingerprint: request.fingerprint,
          status: "in_progress",
          claimId,
          operationId: `operation-${sequence}`,
          resultRef: null,
          result: null,
        });
        return { status: "acquired", operationId: `operation-${sequence}`, claimId };
      }
      if (known.fingerprint !== request.fingerprint) {
        throw IdempotencyError.keyConflict(request.operation);
      }
      if (known.status === "completed") {
        return { status: "replayed", resultRef: known.resultRef, result: known.result };
      }
      throw IdempotencyError.inProgress(request.operation);
    },
    async complete(request) {
      const key = keyOf(request);
      const known = records.get(key);
      if (
        known === undefined ||
        known.status !== "in_progress" ||
        known.claimId !== request.claimId
      ) {
        return false;
      }
      known.status = "completed";
      known.resultRef = request.resultRef ?? null;
      known.result = request.result ?? null;
      return true;
    },
  };
}

export function createFakePolicies(initial = {}) {
  const settings = new Map(Object.entries(initial));
  return {
    async find(documentType) {
      return settings.get(documentType) ?? null;
    },
    async set(documentType, setting) {
      settings.set(documentType, setting);
    },
    async list() {
      return [...settings.values()];
    },
    settings,
  };
}
