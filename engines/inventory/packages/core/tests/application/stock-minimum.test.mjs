import assert from "node:assert/strict";
import test from "node:test";

import {
  ArticleId,
  ArticleIdError,
  Quantity,
  StockMinimum,
  StockMinimumCommands,
  StockMinimumQueries,
  WarehouseError,
  WarehouseId,
} from "../../dist/index.js";

const article = "ART-1";
const otherArticle = "ART-2";
const first = "WH-1";
const second = "WH-2";

function key(articleId, warehouseId) {
  return JSON.stringify([articleId, warehouseId]);
}

function minimum(articleId, warehouseId, value) {
  return new StockMinimum({ articleId, warehouseId, minimum: value });
}

/**
 * Doble en memoria del lector y del escritor: comparten el mapa, asi lo que guarda un comando lo lee
 * la consulta. Cuenta cada peticion para fijar que una operacion no pregunta antes de escribir ni
 * toca el puerto cuando la identidad es invalida.
 */
function createStore(initial = []) {
  const minimums = new Map(
    initial.map((item) => [key(item.articleId.value, item.warehouseId.value), item]),
  );
  const calls = { findMany: 0, save: 0, remove: 0 };

  const reader = {
    findMany: async (keys) => {
      calls.findMany += 1;
      return keys.flatMap(({ articleId, warehouseId }) => {
        const found = minimums.get(key(articleId.value, warehouseId.value));
        return found === undefined ? [] : [found];
      });
    },
  };

  const writer = {
    save: async (item) => {
      calls.save += 1;
      minimums.set(key(item.articleId.value, item.warehouseId.value), item);
    },
    remove: async ({ articleId, warehouseId }) => {
      calls.remove += 1;
      minimums.delete(key(articleId.value, warehouseId.value));
    },
  };

  return {
    reader,
    writer,
    calls,
    get: (articleId, warehouseId) => minimums.get(key(articleId, warehouseId)) ?? null,
    size: () => minimums.size,
  };
}

/** Puertos que fallan si los tocan: la identidad se valida antes de pedirle algo al adaptador. */
function createForbiddenStore() {
  const refuse = () => {
    throw new Error("the port must not be asked with an invalid identity");
  };

  return {
    reader: { findMany: refuse, listBelowAfter: refuse },
    writer: { save: refuse, remove: refuse },
  };
}

/**
 * Doble de la lectura global: guarda los pares con su disponible y su minimo, y pagina por keyset en
 * el orden del contrato —articulo y almacen— recortando con el `limit` que recibe. Apunta cada
 * peticion para ver el cursor que viaja al puerto y la sonda de `limit + 1` que pide el caso de uso.
 */
function createBelowStore(entries = []) {
  const calls = [];

  const reader = {
    findMany: async () => [],
    listBelowAfter: async (after, limit) => {
      calls.push({ after, limit });
      const position = (entry) => `${entry.articleId}|${entry.warehouseId}`;
      const under = entries
        .filter((entry) => entry.available.value < entry.minimum.value)
        .toSorted((left, right) => position(left).localeCompare(position(right)))
        .filter(
          (entry) =>
            after === null ||
            position(entry) > `${after.articleId.value}|${after.warehouseId.value}`,
        );

      return under.slice(0, limit).map((entry) => ({
        articleId: new ArticleId(entry.articleId),
        warehouseId: new WarehouseId(entry.warehouseId),
        available: entry.available,
        minimum: entry.minimum,
      }));
    },
  };

  return { reader, calls: () => calls };
}

/** Un par de la lectura global, con la disponible y el minimo que el adaptador ya calculo. */
function below(articleId, warehouseId, availableValue, minimumValue) {
  return {
    articleId,
    warehouseId,
    available: new Quantity(availableValue),
    minimum: new Quantity(minimumValue),
  };
}

test("setting a minimum saves it once and reading it back returns it", async () => {
  const store = createStore();

  const saved = await StockMinimumCommands.set(store.writer, {
    articleId: " ART-1 ",
    warehouseId: " WH-1 ",
    minimum: 5,
  });
  const found = await StockMinimumQueries.get(store.reader, {
    articleId: article,
    warehouseId: first,
  });

  assert.ok(saved instanceof StockMinimum);
  assert.ok(found instanceof StockMinimum);
  assert.equal(found.articleId.value, article);
  assert.equal(found.warehouseId.value, first);
  assert.equal(found.minimum.value, 5);
  assert.deepEqual(store.calls, { findMany: 1, save: 1, remove: 0 });
});

test("setting the same pair twice keeps the last minimum and does not duplicate it", async () => {
  const store = createStore();

  await StockMinimumCommands.set(store.writer, {
    articleId: article,
    warehouseId: first,
    minimum: 5,
  });
  await StockMinimumCommands.set(store.writer, {
    articleId: article,
    warehouseId: first,
    minimum: 9,
  });

  assert.equal(store.get(article, first).minimum.value, 9);
  assert.equal(store.size(), 1);
});

test("a pair without a minimum answers null", async () => {
  const store = createStore([minimum(article, first, 5)]);

  const found = await StockMinimumQueries.get(store.reader, {
    articleId: otherArticle,
    warehouseId: second,
  });

  assert.equal(found, null);
});

test("removing a minimum deletes it", async () => {
  const store = createStore([minimum(article, first, 5)]);

  await StockMinimumCommands.remove(store.writer, { articleId: article, warehouseId: first });
  const found = await StockMinimumQueries.get(store.reader, {
    articleId: article,
    warehouseId: first,
  });

  assert.equal(found, null);
  assert.equal(store.size(), 0);
  assert.deepEqual(store.calls, { findMany: 1, save: 0, remove: 1 });
});

test("listing minimums asks the reader once for the whole set of keys", async () => {
  const store = createStore([minimum(article, first, 5), minimum(otherArticle, first, 7)]);

  const found = await StockMinimumQueries.list(store.reader, [
    { articleId: article, warehouseId: first },
    { articleId: otherArticle, warehouseId: first },
    { articleId: otherArticle, warehouseId: second },
  ]);

  assert.deepEqual(
    found.map((item) => `${item.articleId.value}|${item.warehouseId.value}`).toSorted(),
    [`${article}|${first}`, `${otherArticle}|${first}`].toSorted(),
  );
  assert.deepEqual(store.calls, { findMany: 1, save: 0, remove: 0 });
});

test("the global below-minimum reading pages by keyset with the limit + 1 probe", async () => {
  const store = createBelowStore([
    below(article, first, 2, 5),
    below(article, second, 0, 7),
    below(otherArticle, first, 1, 4),
    // Un par por encima de su minimo: la lectura es de lo que esta debajo, no de todo lo que tiene minimo.
    below(otherArticle, second, 9, 4),
  ]);

  const head = await StockMinimumQueries.listBelowAfter(store.reader, null, 2);

  assert.equal(head.items.length, 2);
  assert.equal(head.hasMore, true);
  // El caso de uso pide uno de mas para responder `hasMore` sin exigirle un `COUNT` al adaptador.
  assert.equal(store.calls()[0].limit, 3);
  assert.equal(store.calls()[0].after, null);
  assert.deepEqual(
    head.items.map((entry) => `${entry.articleId.value}|${entry.warehouseId.value}`),
    [`${article}|${first}`, `${article}|${second}`],
  );
  // La disponible del par viaja tal como la calculo el adaptador: fisica menos reservas activas.
  assert.deepEqual(
    head.items.map((entry) => `${entry.available.value}|${entry.minimum.value}`),
    ["2|5", "0|7"],
  );

  const last = head.items[head.items.length - 1];
  const tail = await StockMinimumQueries.listBelowAfter(
    store.reader,
    { articleId: last.articleId.value, warehouseId: last.warehouseId.value },
    2,
  );

  // El cursor es el ultimo par leido y la pagina siguiente es el tramo que va despues: sin repetir
  // ni saltear, que es lo que hace que paginas consecutivas compongan una sola secuencia.
  assert.deepEqual(
    tail.items.map((entry) => `${entry.articleId.value}|${entry.warehouseId.value}`),
    [`${otherArticle}|${first}`],
  );
  assert.equal(tail.hasMore, false);
  assert.equal(store.calls()[1].after.articleId.value, article);
  assert.equal(store.calls()[1].after.warehouseId.value, second);
});

test("the global below-minimum reading does not report more when the page fits the limit", async () => {
  const store = createBelowStore([below(article, first, 2, 5), below(article, second, 0, 7)]);

  const page = await StockMinimumQueries.listBelowAfter(store.reader, null, 2);

  // La sonda vuelve con dos y el recorte no sobra: `hasMore` no puede inventar una pagina mas.
  assert.equal(page.items.length, 2);
  assert.equal(page.hasMore, false);
  assert.equal(store.calls()[0].limit, 3);
});

test("the global below-minimum reading answers an empty page when nothing is below", async () => {
  const store = createBelowStore([below(article, first, 9, 5)]);

  const page = await StockMinimumQueries.listBelowAfter(store.reader, null, 2);

  assert.deepEqual(page.items, []);
  assert.equal(page.hasMore, false);
});

test("the global below-minimum reading rejects an invalid cursor before the port", async () => {
  const store = createForbiddenStore();

  await assert.rejects(
    () =>
      StockMinimumQueries.listBelowAfter(store.reader, { articleId: "  ", warehouseId: first }, 2),
    (error) => error instanceof ArticleIdError && error.name === "InvalidArticleIdError",
  );
  await assert.rejects(
    () =>
      StockMinimumQueries.listBelowAfter(store.reader, { articleId: article, warehouseId: " " }, 2),
    (error) => error instanceof WarehouseError && error.name === "InvalidWarehouseIdError",
  );
});

test("an invalid identity is rejected before the port is asked", async () => {
  const store = createForbiddenStore();

  await assert.rejects(
    () =>
      StockMinimumCommands.set(store.writer, {
        articleId: "   ",
        warehouseId: first,
        minimum: 5,
      }),
    (error) => error instanceof ArticleIdError && error.name === "InvalidArticleIdError",
  );
  await assert.rejects(
    () => StockMinimumCommands.remove(store.writer, { articleId: article, warehouseId: "" }),
    (error) => error instanceof WarehouseError && error.name === "InvalidWarehouseIdError",
  );
  await assert.rejects(
    () => StockMinimumQueries.get(store.reader, { articleId: "  ", warehouseId: first }),
    (error) => error instanceof ArticleIdError && error.name === "InvalidArticleIdError",
  );
  await assert.rejects(
    () => StockMinimumQueries.list(store.reader, [{ articleId: article, warehouseId: " " }]),
    (error) => error instanceof WarehouseError && error.name === "InvalidWarehouseIdError",
  );
});
