function creditKey(invoiceId, invoiceLineId) {
  return `${invoiceId}\u0000${invoiceLineId}`;
}

export function createFakeNotes() {
  const notes = new Map();
  const credits = new Map();
  const stats = { noteInserts: 0, creditLocks: 0, creditSaves: 0 };

  const snapshot = () => ({
    notes: new Map(notes),
    credits: new Map(credits),
    stats: { ...stats },
  });
  const restore = (saved) => {
    notes.clear();
    for (const [key, value] of saved.notes) notes.set(key, value);
    credits.clear();
    for (const [key, value] of saved.credits) credits.set(key, value);
    Object.assign(stats, saved.stats);
  };

  const noteReader = {
    async findById(id) {
      return notes.get(id) ?? null;
    },
    async list(filter, after, limit) {
      return [...notes.values()]
        .filter((note) => (after === null ? true : note.id > after))
        .filter((note) => (filter.kind === undefined ? true : note.kind === filter.kind))
        .filter((note) =>
          filter.direction === undefined ? true : note.direction === filter.direction,
        )
        .filter((note) =>
          filter.sourceInvoiceId === undefined
            ? true
            : note.sourceInvoiceId === filter.sourceInvoiceId,
        )
        .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .slice(0, limit);
    },
  };

  const noteWriter = {
    async insert(note) {
      stats.noteInserts += 1;
      if (notes.has(note.id)) return { status: "idTaken" };
      notes.set(note.id, note);
      return { status: "inserted" };
    },
  };

  const creditAccumulator = {
    async lock(seeds) {
      stats.creditLocks += 1;
      const unique = new Map();
      for (const seed of seeds) unique.set(creditKey(seed.invoiceId, seed.invoiceLineId), seed);
      const ordered = [...unique.entries()].toSorted(([left], [right]) =>
        left < right ? -1 : left > right ? 1 : 0,
      );
      return ordered.map(([key, seed]) => {
        const existing = credits.get(key);
        if (existing !== undefined) return existing;
        const zero = seed.eligible.subtract(seed.eligible);
        const state = {
          invoiceId: seed.invoiceId,
          invoiceLineId: seed.invoiceLineId,
          currency: seed.currency,
          eligible: seed.eligible,
          net: zero,
          taxes: [],
          total: zero,
        };
        credits.set(key, state);
        return state;
      });
    },
    async save(states) {
      stats.creditSaves += 1;
      for (const state of states) {
        credits.set(creditKey(state.invoiceId, state.invoiceLineId), state);
      }
    },
  };

  return { noteReader, noteWriter, creditAccumulator, stats, notes, credits, snapshot, restore };
}

export function createFakeReturnLookup() {
  const records = new Map();
  const reader = {
    async findById(id) {
      return records.get(id) ?? null;
    },
    async list(filter, after, limit) {
      return [...records.values()]
        .filter((entry) => (after === null ? true : entry.id > after))
        .filter((entry) =>
          filter.direction === undefined ? true : entry.direction === filter.direction,
        )
        .slice(0, limit);
    },
    async returnedQuantities() {
      return [];
    },
  };
  return {
    reader,
    add(entry) {
      records.set(entry.id, entry);
    },
    records,
    snapshot: () => ({ records: new Map(records) }),
    restore: (saved) => {
      records.clear();
      for (const [key, value] of saved.records) records.set(key, value);
    },
  };
}
