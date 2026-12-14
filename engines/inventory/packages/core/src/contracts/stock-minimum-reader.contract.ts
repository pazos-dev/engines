import { equal, ok } from "node:assert/strict";
import test from "node:test";

import type {
  StockMinimumKey,
  StockMinimumReader,
  StockMinimumWriter,
} from "../application/stock/index.js";
import { ArticleId } from "../domain/shared/index.js";
import { StockMinimum } from "../domain/stock/index.js";
import { WarehouseId } from "../domain/warehouse/index.js";

export interface StockMinimumReaderContractFactory {
  readonly createReader: () => StockMinimumReader | Promise<StockMinimumReader>;
  /**
   * Como deja el adaptador un minimo ya escrito. Por defecto es el `save` del lector cuando tambien
   * escribe; el adaptador de solo lectura pasa aca su propio camino.
   */
  readonly seedMinimums?: (
    reader: StockMinimumReader,
    minimums: readonly StockMinimum[],
  ) => Promise<void>;
  /**
   * Como deja el adaptador la existencia fisica y lo comprometido de un par, que es la resta de la
   * que sale la disponible de la lectura global. La suite no siembra existencias ni reservas por este
   * puerto —no las escribe—, asi que los casos de `listBelowAfter` se registran solo cuando el
   * adaptador aporta el gancho.
   */
  readonly seedLevels?: (
    reader: StockMinimumReader,
    levels: readonly StockMinimumLevelSeed[],
  ) => Promise<void>;
}

/**
 * La existencia fisica de un par y lo que sus reservas activas comprometieron.
 *
 * Son dos numeros y no entidades: el adaptador los guarda por su cuenta —una existencia y una
 * reserva no son puertos de esta suite— y el caso lo unico que necesita es que la disponible salga de
 * la resta.
 */
export interface StockMinimumLevelSeed {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly physical: number;
  readonly reserved: number;
}

const article = new ArticleId("ART-1");
const otherArticle = new ArticleId("ART-2");
const first = new WarehouseId("WH-1");
const second = new WarehouseId("WH-2");
const unknown = new WarehouseId("WH-3");

function minimum(
  articleId: ArticleId,
  warehouseId: WarehouseId,
  value: number | null,
): StockMinimum {
  return new StockMinimum({
    articleId: articleId.value,
    warehouseId: warehouseId.value,
    minimum: value,
  });
}

/** Tres minimos de dos articulos y dos almacenes: los casos piden de mas para ver que falta. */
function sampleMinimums(): readonly StockMinimum[] {
  return [
    minimum(article, first, 5),
    minimum(article, second, 10),
    minimum(otherArticle, first, 7),
  ];
}

function key(articleId: ArticleId, warehouseId: WarehouseId): StockMinimumKey {
  return { articleId, warehouseId };
}

function label(found: StockMinimum): string {
  return `${found.articleId.value}|${found.warehouseId.value}|${found.minimum?.value ?? "none"}`;
}

function sortedLabels(minimums: readonly StockMinimum[]): readonly string[] {
  return minimums.map(label).toSorted();
}

/**
 * Un par de la lectura global, con la disponible que el adaptador ya calculo y su minimo: lo que se
 * compara es lo disponible y no la fisica.
 */
function level(
  articleId: ArticleId,
  warehouseId: WarehouseId,
  physical: number,
  reserved: number,
): StockMinimumLevelSeed {
  return { articleId, warehouseId, physical, reserved };
}

/**
 * Cuatro pares con minimo: tres por debajo y uno por encima, con lo comprometido en el medio.
 *
 * El par con reservas es el que fija que la comparacion es contra la disponible —fisica 10, reservado
 * 7 y minimo 5: fisica 10 alcanza y disponible 3 no—, y el par por encima fija que la lectura es de
 * lo que esta debajo y no de todo lo que tiene minimo.
 */
function sampleLevels(): readonly StockMinimumLevelSeed[] {
  return [
    level(article, first, 3, 0),
    level(article, second, 12, 4),
    level(otherArticle, first, 2, 0),
    level(otherArticle, second, 9, 0),
  ];
}

function sampleLevelMinimums(): readonly StockMinimum[] {
  return [
    minimum(article, first, 5),
    minimum(article, second, 10),
    minimum(otherArticle, first, 7),
    minimum(otherArticle, second, 4),
  ];
}

function pairOf(entry: { articleId: ArticleId; warehouseId: WarehouseId }): StockMinimumKey {
  return { articleId: entry.articleId, warehouseId: entry.warehouseId };
}

function pairLabel(entry: { articleId: ArticleId; warehouseId: WarehouseId }): string {
  return `${entry.articleId.value}|${entry.warehouseId.value}`;
}

export function stockMinimumReaderContract({
  createReader,
  seedMinimums,
  seedLevels,
}: StockMinimumReaderContractFactory): void {
  const seed = async (
    reader: StockMinimumReader,
    minimums: readonly StockMinimum[],
  ): Promise<void> => {
    if (seedMinimums !== undefined) {
      await seedMinimums(reader, minimums);
      return;
    }

    // Un lector de solo lectura no siembra solo: sin el gancho no habria caso que correr.
    const save = (reader as Partial<StockMinimumWriter>).save;
    if (save === undefined) {
      throw new Error("the minimum reader writes nothing: pass seedMinimums to seed it");
    }

    for (const item of minimums) {
      await save.call(reader, item);
    }
  };

  test("stock minimum reader returns only the minimums that exist", async () => {
    const reader = await createReader();
    await seed(reader, sampleMinimums());

    const found = await reader.findMany([
      key(article, first),
      key(article, second),
      key(otherArticle, unknown),
    ]);

    equal(found.length, 2);
    equal(
      sortedLabels(found).join("|"),
      sortedLabels([minimum(article, first, 5), minimum(article, second, 10)]).join("|"),
    );
  });

  test("stock minimum reader answers nothing for a pair without minimum", async () => {
    const reader = await createReader();
    await seed(reader, sampleMinimums());

    const missing = await reader.findMany([key(otherArticle, unknown)]);
    const nothing = await reader.findMany([]);

    equal(missing.length, 0);
    equal(nothing.length, 0);
  });

  test("stock minimum reader answers the same set twice for the same keys", async () => {
    const reader = await createReader();
    await seed(reader, sampleMinimums());
    const keys: readonly StockMinimumKey[] = [key(article, first), key(otherArticle, first)];

    // Ordenado a proposito: el puerto no promete orden, promete que la misma consulta devuelve lo mismo.
    const once = sortedLabels(await reader.findMany(keys));
    const twice = sortedLabels(await reader.findMany(keys));

    equal(once.length, 2);
    equal(once.join("|"), twice.join("|"));
  });

  // Sin el gancho no hay existencia ni reservas que sembrar, y la disponible de la lectura global
  // sale de esas dos: los casos no tendrian que comparar. El adaptador que si las escribe lo aporta.
  if (seedLevels === undefined) {
    return;
  }

  const seedBelow = async (reader: StockMinimumReader): Promise<void> => {
    await seed(reader, sampleLevelMinimums());
    await seedLevels(reader, sampleLevels());
  };

  test("stock minimum reader lists the pairs below their minimum with the available of each", async () => {
    const reader = await createReader();
    await seedBelow(reader);

    const found = await reader.listBelowAfter(null, 10);

    equal(found.length, 3);
    // El orden es el del par: articulo y despues almacen.
    equal(
      found.map(pairLabel).join(","),
      [
        `${article.value}|${first.value}`,
        `${article.value}|${second.value}`,
        `${otherArticle.value}|${first.value}`,
      ].join(","),
    );
    // La disponible es fisica menos reservado: el par de 12 fisicos y 4 comprometidos declara 8.
    equal(
      found.map((entry) => `${entry.available.value}|${entry.minimum.value}`).join(","),
      "3|5,8|10,2|7",
    );
  });

  test("stock minimum reader pages the pairs below the minimum without repeating or skipping one", async () => {
    const reader = await createReader();
    await seedBelow(reader);

    const allOfIt = await reader.listBelowAfter(null, 10);
    const head = await reader.listBelowAfter(null, 2);
    const last = head[head.length - 1];

    ok(head.length > 0);
    ok(last !== undefined);

    const tail = await reader.listBelowAfter(pairOf(last), 2);

    // Paginas consecutivas desde `null` componen la misma secuencia que una sola: el cursor es el
    // ultimo par leido y la pagina siguiente es el tramo que va despues.
    equal(head.map(pairLabel).join(","), allOfIt.slice(0, 2).map(pairLabel).join(","));
    equal(tail.map(pairLabel).join(","), allOfIt.slice(2).map(pairLabel).join(","));
    equal(new Set([...head, ...tail].map(pairLabel)).size, allOfIt.length);
  });

  test("stock minimum reader answers an empty page after the last pair below the minimum", async () => {
    const reader = await createReader();
    await seedBelow(reader);

    const allOfIt = await reader.listBelowAfter(null, 10);
    const last = allOfIt[allOfIt.length - 1];

    ok(last !== undefined);

    const after = await reader.listBelowAfter(pairOf(last), 10);

    // Una pagina vacia es el final de la lectura, y el par que esta en su minimo no aparece.
    equal(after.length, 0);
    equal(
      allOfIt.some((entry) => entry.available.value >= entry.minimum.value),
      false,
    );
  });

  test("stock minimum reader answers nothing when no pair is below its minimum", async () => {
    const reader = await createReader();
    await seed(reader, [minimum(article, first, 1)]);
    await seedLevels(reader, [level(article, first, 10, 0)]);

    const found = await reader.listBelowAfter(null, 10);

    equal(found.length, 0);
  });
}
