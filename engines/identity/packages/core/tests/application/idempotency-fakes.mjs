/**
 * Doble funcional del almacen de idempotencia (D9, D43).
 *
 * Guarda la misma forma que el adaptador: una fila por (operacion, compania, actor, keyHash) con el
 * hash del pedido, el resultado seguro y el vencimiento. El actor y la compania ausentes se
 * normalizan a cadena vacia, igual que el `not null default ''` de PostgreSQL, porque un `unique`
 * con NULL deja pasar duplicados.
 */

function rowKey(scope, keyHash) {
  return [scope.operation, scope.companyId ?? "", scope.actorId ?? "", keyHash].join("\u0000");
}

function copyResult(result) {
  return result === null ? null : JSON.parse(JSON.stringify(result));
}

export function createIdempotencyStoreFake() {
  const items = new Map();
  const calls = { claim: 0, storeResult: 0, claims: [] };

  return {
    calls,
    entries: () => [...items.values()].map((row) => ({ ...row, result: copyResult(row.result) })),
    resultFor: (scope, keyHash) => copyResult(items.get(rowKey(scope, keyHash))?.result ?? null),
    snapshot: () =>
      new Map(
        [...items.entries()].map(([key, row]) => [key, { ...row, result: copyResult(row.result) }]),
      ),
    restore: (snapshot) => {
      items.clear();

      for (const [key, row] of snapshot) {
        items.set(key, { ...row, result: copyResult(row.result) });
      }
    },
    async claim({ scope, keyHash, requestHash, now, expiresAt }) {
      calls.claim += 1;
      calls.claims.push({ scope: { ...scope }, keyHash, requestHash, now, expiresAt });
      const key = rowKey(scope, keyHash);
      const existing = items.get(key);

      if (existing !== undefined && existing.expiresAt.getTime() > now.getTime()) {
        if (existing.requestHash !== requestHash) {
          return { status: "conflict" };
        }

        return { status: "replayed", result: copyResult(existing.result) };
      }

      items.set(key, {
        scope: { ...scope },
        keyHash,
        requestHash,
        result: null,
        createdAt: new Date(now),
        expiresAt: new Date(expiresAt),
      });

      return { status: "acquired" };
    },
    async storeResult({ scope, keyHash, result }) {
      calls.storeResult += 1;
      const key = rowKey(scope, keyHash);
      const existing = items.get(key);

      if (existing === undefined) {
        throw new Error(`the fake has no idempotency row for ${scope.operation}`);
      }

      existing.result = copyResult(result);
    },
  };
}

/**
 * Envuelve una unidad de trabajo para que un fallo revierta el almacen como lo hace la transaccion
 * real: lo escrito antes del error no queda y la clave sigue libre para el reintento.
 */
export function transactionalUnitOfWork(base, store) {
  return {
    ...base,
    async run(work) {
      const snapshot = store.snapshot();

      try {
        return await base.run(work);
      } catch (error) {
        store.restore(snapshot);
        throw error;
      }
    },
    async runLocked(companyId, work) {
      const snapshot = store.snapshot();

      try {
        return await base.runLocked(companyId, work);
      } catch (error) {
        store.restore(snapshot);
        throw error;
      }
    },
  };
}
