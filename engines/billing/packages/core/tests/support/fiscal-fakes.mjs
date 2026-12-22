export function createFakeFiscal() {
  const settings = new Map();
  const operations = new Map();
  const stats = { settingSets: 0, operationInserts: 0, transitions: 0 };

  const snapshot = () => ({
    settings: new Map(settings),
    operations: new Map(operations),
    stats: { ...stats },
  });
  const restore = (saved) => {
    settings.clear();
    for (const [key, value] of saved.settings) settings.set(key, value);
    operations.clear();
    for (const [key, value] of saved.operations) operations.set(key, value);
    Object.assign(stats, saved.stats);
  };

  const fiscalSettingReader = {
    async find(documentKind) {
      return settings.get(documentKind) ?? null;
    },
    async list() {
      return [...settings.values()].toSorted((left, right) =>
        left.documentKind < right.documentKind
          ? -1
          : left.documentKind > right.documentKind
            ? 1
            : 0,
      );
    },
  };

  const fiscalSettingWriter = {
    async set(setting) {
      stats.settingSets += 1;
      settings.set(setting.documentKind, setting);
    },
  };

  const fiscalOperationReader = {
    async findById(documentId) {
      return operations.get(documentId) ?? null;
    },
    async list(filter, after, limit) {
      return [...operations.values()]
        .filter((operation) => (after === null ? true : operation.operationId > after))
        .filter((operation) =>
          filter.status === undefined ? true : operation.status === filter.status,
        )
        .filter((operation) =>
          filter.documentKind === undefined ? true : operation.documentKind === filter.documentKind,
        )
        .toSorted((left, right) =>
          left.operationId < right.operationId ? -1 : left.operationId > right.operationId ? 1 : 0,
        )
        .slice(0, limit);
    },
  };

  const fiscalOperationWriter = {
    async insert(operation) {
      stats.operationInserts += 1;
      if (operations.has(operation.operationId)) return { status: "idTaken" };
      operations.set(operation.operationId, operation);
      return { status: "inserted" };
    },
    async transition(operationId, expectedStatus, operation) {
      stats.transitions += 1;
      const current = operations.get(operationId);
      if (current === undefined) return "notFound";
      if (current.status !== expectedStatus) return "statusConflict";
      operations.set(operationId, operation);
      return "updated";
    },
  };

  return {
    fiscalSettingReader,
    fiscalSettingWriter,
    fiscalOperationReader,
    fiscalOperationWriter,
    stats,
    settings,
    operations,
    snapshot,
    restore,
  };
}

export function createFakeFiscalPort(initial = {}) {
  const queryQueue = [...(initial.query ?? [])];
  const requestQueue = [...(initial.request ?? [])];
  const queryCalls = [];
  const requestCalls = [];

  const port = {
    async requestIssue(request) {
      requestCalls.push(request);
      return requestQueue.shift() ?? { status: "pending" };
    },
    async query(operationId) {
      queryCalls.push(operationId);
      return queryQueue.shift() ?? { status: "pending" };
    },
  };

  return {
    port,
    queryCalls,
    requestCalls,
    queueQuery(result) {
      queryQueue.push(result);
    },
    queueRequest(result) {
      requestQueue.push(result);
    },
  };
}

export function createFakeFiscalDocuments(initial = []) {
  const states = new Map();
  const usedNumbers = new Set();

  for (const entry of initial) {
    add(entry);
  }

  function keyOf(documentKind, documentId) {
    return `${documentKind}\u0000${documentId}`;
  }

  function add(entry) {
    const state = {
      documentId: entry.documentId,
      documentKind: entry.documentKind,
      seriesId: entry.seriesId ?? "series-1",
      seriesCode: entry.seriesCode ?? "A",
      numbering: entry.numbering ?? "internal",
      number: entry.number ?? null,
    };
    states.set(keyOf(state.documentKind, state.documentId), state);
    if (state.number !== null) {
      usedNumbers.add(`${state.seriesId}\u0000${state.number}`);
    }
    return state;
  }

  const documents = {
    async read(documentId, documentKind) {
      const state = states.get(keyOf(documentKind, documentId));
      return state === undefined ? null : Object.freeze({ ...state });
    },
    async completeExternalNumber(documentId, documentKind, number) {
      const state = states.get(keyOf(documentKind, documentId));
      if (state === undefined) return "notFound";
      if (state.numbering !== "external") return "notExternal";
      if (state.number !== null) return "alreadyNumbered";
      const uniqueKey = `${state.seriesId}\u0000${String(number)}`;
      if (usedNumbers.has(uniqueKey)) return "duplicateNumber";
      state.number = number;
      usedNumbers.add(uniqueKey);
      return "completed";
    },
  };

  return {
    documents,
    add,
    states,
    stateOf(documentId, documentKind) {
      return states.get(keyOf(documentKind, documentId)) ?? null;
    },
  };
}
