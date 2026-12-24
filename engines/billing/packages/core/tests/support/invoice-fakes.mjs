import { DocumentSeriesError, SourceLineUsage } from "../../dist/index.js";
import { createFakePosting } from "./integration-fakes.mjs";
import { createFakeFiscal } from "./fiscal-fakes.mjs";

function keyOf(ref) {
  return `${ref.sourceType}\u0000${ref.sourceId}\u0000${ref.sourceLineId}`;
}

function sameRef(left, right) {
  return keyOf(left) === keyOf(right);
}

function voucherKey(invoice) {
  const voucher = invoice.supplierVoucherIdentity();
  if (voucher === null) return null;
  return `${voucher.partyId}\u0000${voucher.typeCode}\u0000${voucher.series}\u0000${voucher.number}`;
}

export function createFakeInvoicing() {
  const invoices = new Map();
  const series = new Map();
  const seriesNext = new Map();
  const usages = new Map();
  const obligations = new Map();
  const outbox = [];
  const posting = createFakePosting();
  const fiscal = createFakeFiscal();
  const stats = {
    invoiceInserts: 0,
    invoiceIssues: 0,
    usageSaves: 0,
    obligationInserts: 0,
    outboxEnqueues: 0,
  };

  const invoiceReader = {
    async findById(id) {
      return invoices.get(id) ?? null;
    },
    async list(filter, after, limit) {
      return [...invoices.values()]
        .filter((invoice) => (after === null ? true : invoice.id > after))
        .filter((invoice) =>
          filter.direction === undefined ? true : invoice.direction === filter.direction,
        )
        .filter((invoice) =>
          filter.status === undefined ? true : invoice.status === filter.status,
        )
        .filter((invoice) =>
          filter.partyId === undefined ? true : invoice.counterparty.partyId === filter.partyId,
        )
        .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .slice(0, limit);
    },
  };

  const duplicateVoucher = (invoice, ignoreId = null) => {
    const key = voucherKey(invoice);
    if (key === null) return false;
    for (const [id, existing] of invoices) {
      if (id === ignoreId) continue;
      if (voucherKey(existing) === key) return true;
    }
    return false;
  };

  const invoiceWriter = {
    async insert(invoice) {
      stats.invoiceInserts += 1;
      if (invoices.has(invoice.id)) return { status: "idTaken" };
      if (duplicateVoucher(invoice)) return { status: "duplicateSupplierVoucher" };
      invoices.set(invoice.id, invoice);
      return { status: "inserted" };
    },
    async update(invoice, expectedRevision) {
      const current = invoices.get(invoice.id);
      if (current === undefined) return "notFound";
      if (current.status === "issued") return "alreadyIssued";
      if (current.revision !== expectedRevision) return "revisionConflict";
      if (duplicateVoucher(invoice, invoice.id)) return "duplicateSupplierVoucher";
      invoices.set(invoice.id, invoice);
      return "updated";
    },
    async issue(invoice) {
      stats.invoiceIssues += 1;
      const current = invoices.get(invoice.id);
      if (current === undefined) return "notFound";
      if (current.status !== "draft") return "alreadyIssued";
      invoices.set(invoice.id, invoice);
      return "issued";
    },
  };

  const documentSeriesReader = {
    async findById(id) {
      return series.get(id) ?? null;
    },
    async list() {
      return [...series.values()].toSorted((left, right) =>
        left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
      );
    },
  };

  const documentSeriesWriter = {
    async insert(entry) {
      if (series.has(entry.id)) return { status: "idTaken" };
      for (const existing of series.values()) {
        if (
          existing.documentType === entry.documentType &&
          existing.seriesCode === entry.seriesCode
        ) {
          return { status: "codeTaken" };
        }
      }
      series.set(entry.id, entry);
      return { status: "inserted" };
    },
    async setActive(entry) {
      if (!series.has(entry.id)) return "notFound";
      series.set(entry.id, entry);
      return "updated";
    },
  };

  const documentSeriesNumbering = {
    async assignNextNumber(seriesId) {
      const entry = series.get(seriesId);
      if (entry === undefined) throw DocumentSeriesError.notFound(seriesId);
      if (entry.numbering !== "internal") {
        throw DocumentSeriesError.externalNumberingUnsupported(entry.id);
      }
      if (!entry.active) throw DocumentSeriesError.inactive(entry.id);
      const next = seriesNext.get(seriesId) ?? entry.rangeFrom;
      if (next > entry.rangeTo) throw DocumentSeriesError.exhausted(entry.id);
      seriesNext.set(seriesId, next + 1);
      return next;
    },
  };

  const usageStore = {
    async read(keys) {
      return keys.map((key) => usages.get(keyOf(key))).filter((usage) => usage !== undefined);
    },
    async lock(seeds) {
      const unique = new Map();
      for (const seed of seeds) unique.set(keyOf(seed), seed);
      const sorted = [...unique.values()].toSorted((left, right) =>
        keyOf(left) < keyOf(right) ? -1 : keyOf(left) > keyOf(right) ? 1 : 0,
      );
      return sorted.map((seed) => {
        const key = keyOf(seed);
        const existing = usages.get(key);
        if (existing !== undefined) return existing;
        return SourceLineUsage.zero(
          {
            sourceType: seed.sourceType,
            sourceId: seed.sourceId,
            sourceLineId: seed.sourceLineId,
          },
          seed.currency,
        );
      });
    },
    async save(entries) {
      stats.usageSaves += 1;
      for (const entry of entries) usages.set(keyOf(entry), entry);
    },
  };

  const obligationReader = {
    async findByInvoiceId(invoiceId) {
      return [...obligations.values()]
        .filter((entry) => entry.invoiceId === invoiceId)
        .toSorted((left, right) => left.sequence - right.sequence);
    },
    async list(filter, after, limit) {
      return [...obligations.values()]
        .filter((entry) => (after === null ? true : entry.id > after))
        .filter((entry) =>
          filter.invoiceId === undefined ? true : entry.invoiceId === filter.invoiceId,
        )
        .filter((entry) =>
          filter.direction === undefined ? true : entry.direction === filter.direction,
        )
        .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .slice(0, limit);
    },
  };

  const obligationWriter = {
    async insertAll(entries) {
      stats.obligationInserts += 1;
      for (const entry of entries) {
        if (obligations.has(entry.id)) throw new Error(`duplicate obligation ${entry.id}`);
        obligations.set(entry.id, entry);
      }
    },
  };

  const outboxStore = {
    async enqueue(request) {
      stats.outboxEnqueues += 1;
      outbox.push({ producer: "billing", ...request });
    },
  };

  const snapshot = () => ({
    invoices: new Map(invoices),
    series: new Map(series),
    seriesNext: new Map(seriesNext),
    usages: new Map(usages),
    obligations: new Map(obligations),
    outbox: outbox.map((entry) => ({ ...entry })),
    posting: posting.snapshot(),
    fiscal: fiscal.snapshot(),
    stats: { ...stats },
  });
  const restore = (saved) => {
    invoices.clear();
    for (const [key, value] of saved.invoices) invoices.set(key, value);
    series.clear();
    for (const [key, value] of saved.series) series.set(key, value);
    seriesNext.clear();
    for (const [key, value] of saved.seriesNext) seriesNext.set(key, value);
    usages.clear();
    for (const [key, value] of saved.usages) usages.set(key, value);
    obligations.clear();
    for (const [key, value] of saved.obligations) obligations.set(key, value);
    outbox.length = 0;
    outbox.push(...saved.outbox);
    posting.restore(saved.posting);
    fiscal.restore(saved.fiscal);
    Object.assign(stats, saved.stats);
  };

  return {
    invoiceReader,
    invoiceWriter,
    documentSeriesReader,
    documentSeriesWriter,
    documentSeriesNumbering,
    usageStore,
    obligationReader,
    obligationWriter,
    outbox: outboxStore,
    stats,
    invoices,
    obligations,
    outboxMessages: outbox,
    series,
    usages,
    sameRef,
    posting,
    postingJobReader: posting.postingJobReader,
    postingJobWriter: posting.postingJobWriter,
    accountingMappingReader: posting.accountingMappingReader,
    accountingMappingWriter: posting.accountingMappingWriter,
    fiscalSettingReader: fiscal.fiscalSettingReader,
    fiscalSettingWriter: fiscal.fiscalSettingWriter,
    fiscalOperationReader: fiscal.fiscalOperationReader,
    fiscalOperationWriter: fiscal.fiscalOperationWriter,
    fiscal,
    snapshot,
    restore,
  };
}
