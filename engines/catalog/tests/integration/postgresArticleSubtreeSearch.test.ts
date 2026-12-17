import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import ArticleQueries from "../../src/core/application/article/articleQueries.js";
import type {
  ArticleSearchInput,
  ArticleSearchResult,
} from "../../src/core/application/article/index.js";
import Article from "../../src/core/domain/article/article.js";
import Category from "../../src/core/domain/category/category.js";
import InMemoryArticleRepository from "../../src/infrastructure/inMemoryArticleRepository.js";
import InMemoryCategoryRepository from "../../src/infrastructure/inMemoryCategoryRepository.js";
import InMemoryCompatibilityRepository from "../../src/infrastructure/inMemoryCompatibilityRepository.js";
import { openHarness, type PostgresHarness } from "./postgresHarness.js";

/**
 * La jerarquía del filtro por subárbol: una raíz con dos ramas y una nieta.
 *
 *   Dispositivos ─ Pantallas ─ Pantallas táctiles
 *                └ Auriculares
 *   Otros
 *   Vacía (existe y no tiene artículos)
 *
 * Las categorías no declaran atributos para que el artículo sea mínimo: lo que se
 * prueba es el filtro, no la herencia.
 */
const hierarchy = (): readonly Category[] => [
  new Category("cat-disp", "Dispositivos", []),
  new Category("cat-pant", "Pantallas", [], { parentId: "cat-disp" }),
  new Category("cat-tact", "Pantallas táctiles", [], { parentId: "cat-pant" }),
  new Category("cat-auri", "Auriculares", [], { parentId: "cat-disp" }),
  new Category("cat-otros", "Otros", []),
  new Category("cat-vacia", "Vacía", []),
];

/** Un artículo de la categoría pedida: el filtro sólo mira su pertenencia (S12). */
const articleOf = (id: string, name: string, category: Category): Article =>
  new Article({
    id,
    name,
    category,
    attributes: [],
    values: [],
    variants: [{ id: `v-${id}`, name, sku: `SKU-${id}`, attributes: [] }],
  });

/** Un artículo en cada rama del árbol: dos raíces, una hija y una nieta. */
const seeds = (): readonly Article[] => [
  articleOf("p-disp", "Dispositivo A15", new Category("cat-disp", "Dispositivos", [])),
  articleOf("p-pant", "Pantalla A02", new Category("cat-pant", "Pantallas", [])),
  articleOf("p-tact", "Pantalla táctil A15", new Category("cat-tact", "Pantallas táctiles", [])),
  articleOf("p-auri", "Auricular A15", new Category("cat-auri", "Auriculares", [])),
  articleOf("p-otro", "Otro producto", new Category("cat-otros", "Otros", [])),
];

/** Los ids de una página, en el orden en que salieron. */
const idsOf = (result: ArticleSearchResult): readonly string[] =>
  result.items.map((item) => item.article.id);

/** Lo que las dos implementaciones tienen que contestar igual. */
const snapshotOf = (result: ArticleSearchResult) => ({
  ids: idsOf(result),
  // Ausentes cuando nadie los pidió: la ausencia también es parte del contrato (S7).
  ...(result.total === undefined ? {} : { total: result.total }),
  ...(result.catalogTotal === undefined ? {} : { catalogTotal: result.catalogTotal }),
  offset: result.offset,
  limit: result.limit,
  hasMore: result.hasMore,
  // El cursor lo emite el motor: los dos adaptadores tienen que dar el mismo string.
  nextCursor: result.nextCursor,
});

describe("Búsqueda por subárbol de categorías: memoria y PostgreSQL (S12)", () => {
  let harness: PostgresHarness;
  let memoryCategories: InMemoryCategoryRepository;
  let memory: ArticleQueries;
  let postgres: ArticleQueries;

  beforeAll(async () => {
    harness = await openHarness("subarbol_busqueda");
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await harness.reset();

    memoryCategories = new InMemoryCategoryRepository("catalogo-test");
    const inMemory = new InMemoryArticleRepository("catalogo-test");

    // El árbol se guarda entero en los dos adaptadores: el padre antes que la hija.
    for (const category of hierarchy()) {
      await harness.categories.save(category);
      await memoryCategories.save(category);
    }

    for (const article of seeds()) {
      await harness.articles.insert(article);
      await inMemory.insert(article);
    }

    // El puerto de compatibilidad no se lee: ningún pedido pide equipo (S24).
    memory = new ArticleQueries(
      inMemory,
      new InMemoryCompatibilityRepository("catalogo-test"),
      memoryCategories,
    );
    postgres = new ArticleQueries(
      harness.articles,
      new InMemoryCompatibilityRepository("catalogo-test"),
      harness.categories,
    );
  });

  /**
   * Corre el mismo pedido en los dos adaptadores y exige la misma respuesta.
   *
   * La comparación es la regla: ids en orden, conteos, ventana, `hasMore` y el cursor
   * opaco salen iguales o el pedido falla acá.
   */
  const both = async (input: ArticleSearchInput): Promise<ArticleSearchResult> => {
    const fromMemory = await memory.search(input);
    const fromPostgres = await postgres.search(input);

    expect(snapshotOf(fromPostgres)).toEqual(snapshotOf(fromMemory));

    return fromPostgres;
  };

  it("devuelve la categoría pedida y todos sus descendientes, sin tope de profundidad", async () => {
    const result = await both({ categoryId: "cat-disp", counts: "exact" });

    // La nieta `cat-tact` entra: el subárbol no asume una profundidad fija (S13).
    expect(idsOf(result)).toEqual(["p-auri", "p-disp", "p-pant", "p-tact"]);
    expect(result.total).toBe(4);
    // El catálogo completo no es el filtro (S7).
    expect(result.catalogTotal).toBe(5);
    expect(result.nextCursor).toBeNull();
  });

  it("no trae la rama hermana ni el padre de la categoría pedida", async () => {
    const result = await both({ categoryId: "cat-pant", counts: "exact" });

    expect(idsOf(result)).toEqual(["p-pant", "p-tact"]);
    expect(result.total).toBe(2);
    expect(result.catalogTotal).toBe(5);
  });

  it("combina el subárbol con el texto de la búsqueda", async () => {
    const inside = await both({ text: "tact", categoryId: "cat-disp", counts: "exact" });
    const outside = await both({ text: "otro", categoryId: "cat-disp", counts: "exact" });

    expect(idsOf(inside)).toEqual(["p-tact"]);
    expect(inside.total).toBe(1);
    // El texto coincide, pero el artículo vive fuera del subárbol.
    expect(outside.items).toEqual([]);
    expect(outside.total).toBe(0);
  });

  it("pagina con el cursor dentro del subárbol con los mismos conteos", async () => {
    const first = await both({ categoryId: "cat-disp", page: { limit: 2 }, counts: "exact" });
    const second = await both({
      categoryId: "cat-disp",
      page: { limit: 2, cursor: first.nextCursor ?? "" },
      counts: "exact",
    });

    expect(idsOf(first)).toEqual(["p-auri", "p-disp"]);
    expect(first.hasMore).toBe(true);
    expect(first.total).toBe(4);
    expect(idsOf(second)).toEqual(["p-pant", "p-tact"]);
    expect(second.hasMore).toBe(false);
    expect(second.nextCursor).toBeNull();
    // El total del filtro no depende de la página.
    expect(second.total).toBe(4);
  });

  it("combina el subárbol con el desplazamiento y conserva el total del filtro", async () => {
    const result = await both({
      categoryId: "cat-disp",
      page: { offset: 1, limit: 2 },
      counts: "exact",
    });

    expect(idsOf(result)).toEqual(["p-disp", "p-pant"]);
    expect(result.offset).toBe(1);
    expect(result.limit).toBe(2);
    expect(result.total).toBe(4);
    expect(result.catalogTotal).toBe(5);
  });

  it("un categoryId inexistente devuelve ventana vacía con total 0 y sin error", async () => {
    const result = await both({ categoryId: "cat-fantasma", counts: "exact" });

    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.catalogTotal).toBe(5);
    expect(result.nextCursor).toBeNull();
    expect(result.hasMore).toBe(false);
  });

  it("una categoría sin artículos devuelve la ventana vacía con total 0", async () => {
    const result = await both({ categoryId: "cat-vacia", counts: "exact" });

    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.catalogTotal).toBe(5);
  });

  it("sin categoryId devuelve todo el catálogo, como antes del filtro", async () => {
    const result = await both({ counts: "exact" });

    expect(idsOf(result)).toEqual(["p-auri", "p-disp", "p-otro", "p-pant", "p-tact"]);
    expect(result.total).toBe(5);
  });

  it("el filtro de categoría no cambia lo que el artículo trae consigo", async () => {
    const result = await both({ categoryId: "cat-pant", counts: "exact" });

    // La ventana sigue devolviendo el agregado completo, con su categoría (S17).
    expect(result.items.map((item) => item.article.categoryId)).toEqual(["cat-pant", "cat-tact"]);
  });
});
