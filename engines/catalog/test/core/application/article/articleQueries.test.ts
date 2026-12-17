import { describe, expect, it } from "vitest";

import { InvalidPageError } from "../../../../src/core/application/shared/invalidPageError.js";
import ArticleQueries from "../../../../src/core/application/article/articleQueries.js";
import type { ArticleSearchResult } from "../../../../src/core/application/article/articleQueries.js";
import Category from "../../../../src/core/domain/category/category.js";
import type {
  CategoryFilter,
  CategoryPage,
} from "../../../../src/core/domain/category/categoryQuery.js";
import type CategoryRepository from "../../../../src/core/domain/category/categoryRepository.js";
import Article from "../../../../src/core/domain/article/article.js";
import type ArticleRepository from "../../../../src/core/domain/article/articleRepository.js";
import type { ArticleState } from "../../../../src/core/domain/article/articleRepository.js";
import type {
  ArticleFilter,
  ArticlePage,
} from "../../../../src/core/domain/article/articleQuery.js";
import type { ArticleVariantData } from "../../../../src/core/domain/article/articleVariant.js";
import Compatibility, {
  type CompatibilityEffect,
  type CompatibilityValue,
} from "../../../../src/core/domain/compatibility/compatibility.js";
import { InvalidCompatibilityError } from "../../../../src/core/domain/compatibility/compatibilityErrors.js";
import type CompatibilityRepository from "../../../../src/core/domain/compatibility/compatibilityRepository.js";
import InMemoryArticleRepository from "../../../../src/infrastructure/inMemoryArticleRepository.js";
import InMemoryCategoryRepository from "../../../../src/infrastructure/inMemoryCategoryRepository.js";
import InMemoryCompatibilityRepository from "../../../../src/infrastructure/inMemoryCompatibilityRepository.js";

/** La categoría que comparten los artículos de la consulta. */
const celulares = new Category("cat-cel", "Celulares", []);

/** La variante base que el motor arma para un artículo sin ejes. */
const varianteBase = (name: string): readonly ArticleVariantData[] => [
  { id: `v-${name}`, name, sku: `SKU-${name}`, attributes: [] },
];

/** Un artículo de partida: la consulta solo lee nombres e ids. */
interface Seed {
  id: string;
  name: string;
}

/** El adaptador real y los artículos que ya viven en él. */
interface Scenario {
  repository: InMemoryArticleRepository;
  compatibility: InMemoryCompatibilityRepository;
  queries: ArticleQueries;
  articles: readonly Article[];
}

/** Los artículos de los seeds, guardados en el adaptador real. */
const seeded = async (
  repository: InMemoryArticleRepository,
  seeds: readonly Seed[],
): Promise<readonly Article[]> => {
  const articles = seeds.map(
    (seed) =>
      new Article({
        id: seed.id,
        name: seed.name,
        category: celulares,
        attributes: [],
        values: [],
        variants: varianteBase(seed.name),
      }),
  );

  for (const article of articles) {
    await repository.insert(article);
  }

  return articles;
};

const scenario = async (seeds: readonly Seed[]): Promise<Scenario> => {
  const repository = new InMemoryArticleRepository("catalogo-test");
  const compatibility = new InMemoryCompatibilityRepository("catalogo-test");
  const articles = await seeded(repository, seeds);

  return {
    repository,
    compatibility,
    // Sin `categoryId` en el pedido el puerto de categorías no se lee (S12).
    queries: new ArticleQueries(
      repository,
      compatibility,
      new InMemoryCategoryRepository("catalogo-test"),
    ),
    articles,
  };
};

/**
 * La jerarquía del filtro por subárbol: una raíz con dos ramas y una nieta.
 *
 *   Dispositivos ─ Pantallas ─ Pantallas táctiles
 *                └ Auriculares
 *   Otros
 *   Vacía (existe y no tiene artículos)
 */
const hierarchy = async (): Promise<InMemoryCategoryRepository> => {
  const categories = new InMemoryCategoryRepository("catalogo-test");

  await categories.save(new Category("cat-disp", "Dispositivos", []));
  await categories.save(new Category("cat-pant", "Pantallas", [], { parentId: "cat-disp" }));
  await categories.save(
    new Category("cat-tact", "Pantallas táctiles", [], { parentId: "cat-pant" }),
  );
  await categories.save(new Category("cat-auri", "Auriculares", [], { parentId: "cat-disp" }));
  await categories.save(new Category("cat-otros", "Otros", []));
  await categories.save(new Category("cat-vacia", "Vacía", []));

  return categories;
};

/** Un artículo de la jerarquía: el filtro sólo mira la categoría que guarda. */
interface TreeSeed extends Seed {
  readonly categoryId: string;
}

const articleIn = (seed: TreeSeed): Article =>
  new Article({
    id: seed.id,
    name: seed.name,
    category: new Category(seed.categoryId, seed.categoryId, []),
    attributes: [],
    values: [],
    variants: varianteBase(seed.name),
  });

/** El motor y el adaptador reales sobre la jerarquía de categorías. */
interface TreeScenario {
  categories: InMemoryCategoryRepository;
  repository: InMemoryArticleRepository;
  queries: ArticleQueries;
}

const treeScenario = async (
  seeds: readonly TreeSeed[],
  given?: InMemoryCategoryRepository,
): Promise<TreeScenario> => {
  const categories = given ?? (await hierarchy());
  const repository = new InMemoryArticleRepository("catalogo-test");

  for (const seed of seeds) {
    await repository.insert(articleIn(seed));
  }

  return {
    categories,
    repository,
    queries: new ArticleQueries(
      repository,
      new InMemoryCompatibilityRepository("catalogo-test"),
      categories,
    ),
  };
};

/** Un par del equipo o del objetivo: los casos hablan de atributo y valor. */
const pair = (attributeId: string, value: string): CompatibilityValue => ({
  attributeId,
  value,
});

/** Declara un enunciado directo en el adaptador: la consulta solo lo lee. */
const declare = async (
  repository: InMemoryCompatibilityRepository,
  id: string,
  articleId: string,
  effect: CompatibilityEffect,
  target: readonly CompatibilityValue[],
): Promise<void> => {
  await repository.insert(new Compatibility({ id, articleId, effect, target }));
};

/** 25 artículos numerados: alcanzan para dos páginas y para una vacía. */
const manySeeds = (count: number): readonly Seed[] =>
  Array.from({ length: count }, (_, index) => {
    const number = String(index + 1).padStart(2, "0");

    return { id: `p-${number}`, name: `Artículo ${number}` };
  });

/** Los ids de una página, en el orden en que salieron. */
const idsOf = (result: ArticleSearchResult): readonly string[] =>
  result.items.map((item) => item.article.id);

/** Los ids con su veredicto: el orden y el veredicto son parte del contrato. */
const verdictsOf = (result: ArticleSearchResult): readonly string[] =>
  result.items.map((item) =>
    item.compatibilities === undefined
      ? `${item.article.id}:nada`
      : `${item.article.id}:${item.compatibilities.verdict}`,
  );

/** Los ids de los enunciados que volvieron con el artículo. */
const statementIdsOf = (result: ArticleSearchResult): readonly string[] =>
  result.items[0]?.compatibilities?.statements.map((statement) => statement.id) ?? [];

/** Captura el rechazo: la página inválida se distingue por su código. */
const rejectionOf = async (operation: () => Promise<unknown>): Promise<Error> => {
  try {
    await operation();
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }

    throw error;
  }

  throw new Error("se esperaba un rechazo");
};

/**
 * Cuenta las lecturas del puerto de compatibilidad y delega en el adaptador real.
 *
 * La optimización es parte del contrato: una sola lectura por página (S24).
 */
class CountingCompatibilityRepository implements CompatibilityRepository {
  private readonly _inner: InMemoryCompatibilityRepository;
  private _findMatchingCalls = 0;
  private _findByArticleIdCalls = 0;

  constructor(inner: InMemoryCompatibilityRepository) {
    this._inner = inner;
  }

  get findMatchingCalls(): number {
    return this._findMatchingCalls;
  }

  get findByArticleIdCalls(): number {
    return this._findByArticleIdCalls;
  }

  async findById(id: string): Promise<Compatibility | null> {
    return this._inner.findById(id);
  }

  async findByArticleId(articleId: string): Promise<readonly Compatibility[]> {
    this._findByArticleIdCalls += 1;
    return this._inner.findByArticleId(articleId);
  }

  async findMatching(values: readonly CompatibilityValue[]): Promise<readonly Compatibility[]> {
    this._findMatchingCalls += 1;
    return this._inner.findMatching(values);
  }

  async insert(compatibility: Compatibility): Promise<void> {
    await this._inner.insert(compatibility);
  }

  async remove(id: string): Promise<void> {
    await this._inner.remove(id);
  }

  async removeByArticleId(articleId: string): Promise<void> {
    await this._inner.removeByArticleId(articleId);
  }
}

/**
 * Cuenta las lecturas del puerto de artículo y delega en el adaptador real.
 *
 * Sirve para probar que un equipo inválido se rechaza antes de leer (S24).
 */
class CountingArticleRepository implements ArticleRepository {
  private readonly _inner: InMemoryArticleRepository;
  private _searchCalls = 0;

  constructor(inner: InMemoryArticleRepository) {
    this._inner = inner;
  }

  get searchCalls(): number {
    return this._searchCalls;
  }

  async findById(id: string): Promise<Article | null> {
    return this._inner.findById(id);
  }

  async findByIds(ids: readonly string[]): Promise<readonly Article[]> {
    return this._inner.findByIds(ids);
  }

  async findByVariantSku(sku: string): Promise<Article | null> {
    return this._inner.findByVariantSku(sku);
  }

  async insert(article: Article): Promise<void> {
    await this._inner.insert(article);
  }

  async update(article: Article, expectedRevision: number): Promise<void> {
    await this._inner.update(article, expectedRevision);
  }

  async stateOf(id: string): Promise<ArticleState | null> {
    return this._inner.stateOf(id);
  }

  async remove(id: string): Promise<void> {
    await this._inner.remove(id);
  }

  async search(filter: ArticleFilter): Promise<ArticlePage> {
    this._searchCalls += 1;
    return this._inner.search(filter);
  }
}

describe("ArticleQueries", () => {
  it("devuelve la primera página por defecto: offset 0 y límite 20", async () => {
    const { queries } = await scenario(manySeeds(25));

    const result = await queries.search({ counts: "exact" });

    expect(result.offset).toBe(0);
    expect(result.limit).toBe(20);
    expect(result.total).toBe(25);
    expect(idsOf(result)).toEqual(
      manySeeds(25)
        .slice(0, 20)
        .map((seed) => seed.id),
    );
  });

  it("cuenta el total del filtro, no el de la ventana devuelta", async () => {
    const { queries } = await scenario([
      { id: "p-1", name: "Celulares" },
      { id: "p-2", name: "Carnes" },
      { id: "p-3", name: "CELULARES baratos" },
    ]);

    const result = await queries.search({ text: "celu", counts: "exact" });

    expect(result.total).toBe(2);
    expect(idsOf(result)).toEqual(["p-1", "p-3"]);
  });

  it("informa el total del catálogo aunque el filtro acote la búsqueda", async () => {
    const { queries } = await scenario([
      { id: "p-1", name: "Celulares" },
      { id: "p-2", name: "Carnes" },
      { id: "p-3", name: "CELULARES baratos" },
    ]);

    const result = await queries.search({ text: "celu", counts: "exact" });

    expect(result.total).toBe(2);
    expect(result.catalogTotal).toBe(3);
  });

  it("iguala catalogTotal y total cuando no hay texto", async () => {
    const { queries } = await scenario([
      { id: "p-1", name: "Celulares" },
      { id: "p-2", name: "Carnes" },
    ]);

    const all = await queries.search({ counts: "exact" });
    const windowed = await queries.search({
      page: { offset: 1, limit: 1 },
      counts: "exact",
    });

    expect(all.catalogTotal).toBe(all.total);
    expect(windowed.catalogTotal).toBe(2);
    expect(windowed.total).toBe(2);
    expect(windowed.items).toHaveLength(1);
  });

  it("mantiene catalogTotal con una página más allá del total", async () => {
    const { queries } = await scenario([
      { id: "p-1", name: "Celulares" },
      { id: "p-2", name: "Carnes" },
      { id: "p-3", name: "Zapatos" },
    ]);

    const result = await queries.search({
      text: "celu",
      page: { offset: 10 },
      counts: "exact",
    });

    expect(result.items).toEqual([]);
    expect(result.total).toBe(1);
    expect(result.catalogTotal).toBe(3);
  });

  it("devuelve la página siguiente con el offset pedido", async () => {
    const { queries } = await scenario(manySeeds(25));

    const result = await queries.search({
      page: { offset: 20 },
      counts: "exact",
    });

    expect(result.offset).toBe(20);
    expect(result.limit).toBe(20);
    expect(result.total).toBe(25);
    expect(idsOf(result)).toEqual(["p-21", "p-22", "p-23", "p-24", "p-25"]);
  });

  it("devuelve una página vacía cuando se pasa del total, sin tocar el total", async () => {
    const { queries } = await scenario(manySeeds(25));

    const result = await queries.search({
      page: { offset: 100 },
      counts: "exact",
    });

    expect(result.items).toEqual([]);
    expect(result.total).toBe(25);
    expect(result.offset).toBe(100);
  });

  it("filtra por nombre sin mirar mayúsculas ni acentos", async () => {
    const { queries } = await scenario([
      { id: "p-1", name: "Celúlares" },
      { id: "p-2", name: "Carnes" },
    ]);

    const result = await queries.search({ text: "celu", counts: "exact" });

    expect(idsOf(result)).toEqual(["p-1"]);
    expect(result.total).toBe(1);
  });

  it("ordena por nombre sin mirar mayúsculas ni acentos y desempata por id", async () => {
    const { queries } = await scenario([
      { id: "p-b", name: "ÁRBOL" },
      { id: "p-a", name: "arbol" },
      { id: "p-c", name: "Banana" },
      { id: "p-d", name: "Zeta" },
    ]);

    const result = await queries.search({});

    expect(idsOf(result)).toEqual(["p-a", "p-b", "p-c", "p-d"]);
  });

  it("acepta los bordes del límite: 1 y 100", async () => {
    const { queries } = await scenario(manySeeds(25));

    const smallest = await queries.search({ page: { limit: 1 } });
    const largest = await queries.search({ page: { limit: 100 } });

    expect(smallest.items).toHaveLength(1);
    expect(smallest.limit).toBe(1);
    expect(largest.items).toHaveLength(25);
    expect(largest.limit).toBe(100);
  });

  it("rechaza el límite 0 como página inválida", async () => {
    const { queries } = await scenario(manySeeds(3));

    const rejection = await rejectionOf(() => queries.search({ page: { limit: 0 } }));

    expect(rejection).toBeInstanceOf(InvalidPageError);
    expect(rejection).toMatchObject({ code: "PAGE_INVALID" });
    expect(rejection.message).toContain("0");
  });

  it("rechaza el límite 101 como página inválida", async () => {
    const { queries } = await scenario(manySeeds(3));

    const rejection = await rejectionOf(() => queries.search({ page: { limit: 101 } }));

    expect(rejection).toBeInstanceOf(InvalidPageError);
    expect(rejection).toMatchObject({ code: "PAGE_INVALID" });
    expect(rejection.message).toContain("101");
  });

  it("rechaza el offset negativo como página inválida", async () => {
    const { queries } = await scenario(manySeeds(3));

    const rejection = await rejectionOf(() => queries.search({ page: { offset: -1 } }));

    expect(rejection).toBeInstanceOf(InvalidPageError);
    expect(rejection).toMatchObject({ code: "PAGE_INVALID" });
    expect(rejection.message).toContain("-1");
  });

  it("rechaza un offset o un límite que no sean enteros", async () => {
    const { queries } = await scenario(manySeeds(3));

    const offsetRejection = await rejectionOf(() => queries.search({ page: { offset: 1.5 } }));
    const limitRejection = await rejectionOf(() => queries.search({ page: { limit: 2.5 } }));

    expect(offsetRejection).toBeInstanceOf(InvalidPageError);
    expect(offsetRejection).toMatchObject({ code: "PAGE_INVALID" });
    expect(limitRejection).toBeInstanceOf(InvalidPageError);
    expect(limitRejection).toMatchObject({ code: "PAGE_INVALID" });
  });

  it("no muta el repositorio: los artículos siguen siendo los mismos", async () => {
    const { repository, queries, articles } = await scenario(manySeeds(25));

    const first = await queries.search({ text: "artículo 1" });
    const second = await queries.search({ text: "artículo 1" });

    expect(idsOf(second)).toEqual(idsOf(first));
    for (const article of articles) {
      expect(await repository.findById(article.id)).toBe(article);
    }
  });

  it("no lee la compatibilidad ni trae el campo cuando no se pide", async () => {
    const articles = new InMemoryArticleRepository("catalogo-test");
    await seeded(articles, [{ id: "p-1", name: "Pantalla A02" }]);
    const inner = new InMemoryCompatibilityRepository("catalogo-test");
    await declare(inner, "c-1", "p-1", "include", []);
    const counting = new CountingCompatibilityRepository(inner);
    const queries = new ArticleQueries(
      articles,
      counting,
      new InMemoryCategoryRepository("catalogo-test"),
    );

    const result = await queries.search({});

    expect(idsOf(result)).toEqual(["p-1"]);
    expect(Object.keys(result.items[0] ?? {})).toEqual(["article"]);
    expect(result.items[0]).not.toHaveProperty("compatibilities");
    expect(counting.findMatchingCalls).toBe(0);
    expect(counting.findByArticleIdCalls).toBe(0);
  });

  it("adjunta included al que sirve y excluded al que declara la exclusión", async () => {
    const { compatibility, queries } = await scenario([
      { id: "p-1", name: "Pantalla A02" },
      { id: "p-2", name: "Pantalla A10" },
      { id: "p-3", name: "Funda genérica" },
    ]);
    await declare(compatibility, "c-1", "p-1", "include", [pair("at-marca", "Samsung")]);
    await declare(compatibility, "c-2", "p-2", "exclude", [pair("at-marca", "Samsung")]);

    const result = await queries.search({
      compatibilities: { values: [pair("at-marca", " samsung ")] },
    });

    expect(verdictsOf(result)).toEqual(["p-3:nada", "p-1:included", "p-2:excluded"]);
  });

  it("no trae compatibilidades cuando el artículo no dice nada del equipo", async () => {
    const { compatibility, queries } = await scenario([{ id: "p-1", name: "Pantalla A02" }]);
    await declare(compatibility, "c-1", "p-1", "include", [pair("at-marca", "Xiaomi")]);

    const result = await queries.search({
      compatibilities: { values: [pair("at-marca", "Samsung")] },
    });

    expect(idsOf(result)).toEqual(["p-1"]);
    expect(result.items[0]).not.toHaveProperty("compatibilities");
  });

  it("devuelve sólo los enunciados que cubren el equipo, no todos los del artículo", async () => {
    const { compatibility, queries } = await scenario([{ id: "p-1", name: "Pin de carga" }]);
    await declare(compatibility, "c-1", "p-1", "include", []);
    await declare(compatibility, "c-2", "p-1", "include", [pair("at-marca", "Xiaomi")]);
    await declare(compatibility, "c-3", "p-1", "exclude", [
      pair("at-marca", "Samsung"),
      pair("at-modelo", "A02"),
    ]);

    const result = await queries.search({
      compatibilities: {
        values: [pair("at-marca", "Samsung"), pair("at-modelo", "A02")],
      },
    });

    expect(statementIdsOf(result)).toEqual(["c-1", "c-3"]);
    expect(result.items[0]?.compatibilities?.verdict).toBe("excluded");
  });

  it("lee el puerto de compatibilidad una sola vez por página", async () => {
    const articles = new InMemoryArticleRepository("catalogo-test");
    await seeded(articles, manySeeds(5));
    const inner = new InMemoryCompatibilityRepository("catalogo-test");
    for (const seed of manySeeds(5)) {
      await declare(inner, `c-${seed.id}`, seed.id, "include", []);
    }
    const counting = new CountingCompatibilityRepository(inner);
    const queries = new ArticleQueries(
      articles,
      counting,
      new InMemoryCategoryRepository("catalogo-test"),
    );

    const result = await queries.search({
      page: { limit: 5 },
      compatibilities: { values: [pair("at-marca", "Samsung")] },
    });

    expect(result.items).toHaveLength(5);
    expect(counting.findMatchingCalls).toBe(1);
  });

  it("rechaza un equipo con un atributo repetido antes de leer", async () => {
    const articles = new InMemoryArticleRepository("catalogo-test");
    await seeded(articles, [{ id: "p-1", name: "Pantalla A02" }]);
    const countingArticles = new CountingArticleRepository(articles);
    const counting = new CountingCompatibilityRepository(
      new InMemoryCompatibilityRepository("catalogo-test"),
    );
    const queries = new ArticleQueries(
      countingArticles,
      counting,
      new InMemoryCategoryRepository("catalogo-test"),
    );

    const rejection = await rejectionOf(() =>
      queries.search({
        compatibilities: {
          values: [pair("at-marca", "Samsung"), pair("at-marca", "Xiaomi")],
        },
      }),
    );

    expect(rejection).toBeInstanceOf(InvalidCompatibilityError);
    expect(rejection).toMatchObject({ code: "COMPATIBILITY_INVALID" });
    expect(countingArticles.searchCalls).toBe(0);
    expect(counting.findMatchingCalls).toBe(0);
  });

  it("mantiene la ventana y el total con el pedido de compatibilidades", async () => {
    const { compatibility, queries } = await scenario(manySeeds(25));
    for (const seed of manySeeds(25)) {
      await declare(compatibility, `c-${seed.id}`, seed.id, "include", []);
    }

    const result = await queries.search({
      page: { offset: 20 },
      compatibilities: { values: [pair("at-marca", "Samsung")] },
      counts: "exact",
    });

    expect(idsOf(result)).toEqual(["p-21", "p-22", "p-23", "p-24", "p-25"]);
    expect(verdictsOf(result)).toEqual([
      "p-21:included",
      "p-22:included",
      "p-23:included",
      "p-24:included",
      "p-25:included",
    ]);
    expect(result.total).toBe(25);
    expect(result.catalogTotal).toBe(25);
    expect(result.offset).toBe(20);
    expect(result.limit).toBe(20);
  });
});

/**
 * Cuenta las lecturas del subárbol y delega en el adaptador real.
 *
 * El subárbol se resuelve una sola vez por búsqueda: una lectura por descendiente
 * sería el N+1 que la spec evita (S12).
 */
class CountingCategoryRepository implements CategoryRepository {
  private readonly _inner: InMemoryCategoryRepository;
  private _findSubtreeCalls = 0;

  constructor(inner: InMemoryCategoryRepository) {
    this._inner = inner;
  }

  get findSubtreeCalls(): number {
    return this._findSubtreeCalls;
  }

  async findById(id: string): Promise<Category | null> {
    return this._inner.findById(id);
  }

  async findAll(): Promise<readonly Category[]> {
    return this._inner.findAll();
  }

  async save(category: Category): Promise<void> {
    await this._inner.save(category);
  }

  async remove(id: string): Promise<void> {
    await this._inner.remove(id);
  }

  async findSubtree(categoryId: string): Promise<readonly Category[]> {
    this._findSubtreeCalls += 1;

    return this._inner.findSubtree(categoryId);
  }

  async search(filter: CategoryFilter): Promise<CategoryPage> {
    return this._inner.search(filter);
  }
}

describe("ArticleQueries: filtro de artículos por subárbol (S12)", () => {
  /** Un artículo en cada rama del árbol: dos raíces, una hija y una nieta. */
  const branches = (): readonly TreeSeed[] => [
    { id: "p-disp", name: "Dispositivo", categoryId: "cat-disp" },
    { id: "p-pant", name: "Pantalla", categoryId: "cat-pant" },
    { id: "p-tact", name: "Táctil", categoryId: "cat-tact" },
    { id: "p-auri", name: "Auricular", categoryId: "cat-auri" },
    { id: "p-otro", name: "Otro", categoryId: "cat-otros" },
  ];

  it("devuelve la categoría pedida y todos sus descendientes", async () => {
    const { queries } = await treeScenario(branches());

    const result = await queries.search({ categoryId: "cat-disp", counts: "exact" });

    // Orden plegado: auricular, dispositivo, pantalla, táctil. "Otro" es otra rama.
    expect(idsOf(result)).toEqual(["p-auri", "p-disp", "p-pant", "p-tact"]);
    expect(result.total).toBe(4);
    expect(result.catalogTotal).toBe(5);
  });

  it("no trae a la rama hermana ni al padre de la categoría pedida", async () => {
    const { queries } = await treeScenario(branches());

    const result = await queries.search({ categoryId: "cat-pant", counts: "exact" });

    // La hija entra, la nieta también; el padre y la hermana no.
    expect(idsOf(result)).toEqual(["p-pant", "p-tact"]);
    expect(result.total).toBe(2);
    expect(result.catalogTotal).toBe(5);
  });

  it("combina el subárbol con el texto de la búsqueda", async () => {
    const { queries } = await treeScenario(branches());

    const inside = await queries.search({
      text: "tact",
      categoryId: "cat-disp",
      counts: "exact",
    });
    const outside = await queries.search({
      text: "otro",
      categoryId: "cat-disp",
      counts: "exact",
    });

    expect(idsOf(inside)).toEqual(["p-tact"]);
    expect(inside.total).toBe(1);
    expect(inside.catalogTotal).toBe(5);
    // El texto coincide, pero el artículo vive fuera del subárbol.
    expect(outside.items).toEqual([]);
    expect(outside.total).toBe(0);
  });

  it("combina el subárbol con la ventana y conserva el total del filtro", async () => {
    const { queries } = await treeScenario(branches());

    const result = await queries.search({
      categoryId: "cat-disp",
      page: { offset: 1, limit: 2 },
      counts: "exact",
    });

    expect(idsOf(result)).toEqual(["p-disp", "p-pant"]);
    expect(result.offset).toBe(1);
    expect(result.limit).toBe(2);
    // El total es el del filtro completo, no el de la ventana (S7).
    expect(result.total).toBe(4);
    expect(result.catalogTotal).toBe(5);
  });

  it("sigue paginando con el cursor sin salir del subárbol", async () => {
    const { queries } = await treeScenario(branches());

    const first = await queries.search({ categoryId: "cat-disp", page: { limit: 2 } });
    const second = await queries.search({
      categoryId: "cat-disp",
      page: { limit: 2, cursor: first.nextCursor ?? "" },
    });

    expect(idsOf(first)).toEqual(["p-auri", "p-disp"]);
    expect(first.hasMore).toBe(true);
    expect(idsOf(second)).toEqual(["p-pant", "p-tact"]);
    expect(second.hasMore).toBe(false);
    expect(second.nextCursor).toBeNull();
  });

  it("un categoryId inexistente devuelve ventana vacía con total 0 y sin error", async () => {
    const { queries } = await treeScenario(branches());

    const result = await queries.search({ categoryId: "cat-fantasma", counts: "exact" });

    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
    // El total del catálogo no es el del filtro: sigue contando todo (S7).
    expect(result.catalogTotal).toBe(5);
    expect(result.hasMore).toBe(false);
    expect(result.nextCursor).toBeNull();
  });

  it("una categoría sin artículos devuelve la ventana vacía con total 0", async () => {
    const { queries } = await treeScenario(branches());

    const result = await queries.search({ categoryId: "cat-vacia", counts: "exact" });

    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.catalogTotal).toBe(5);
  });

  it("sin categoryId devuelve todos los artículos, como antes del filtro", async () => {
    const { queries } = await treeScenario(branches());

    const result = await queries.search({ counts: "exact" });

    expect(idsOf(result)).toEqual(["p-auri", "p-disp", "p-otro", "p-pant", "p-tact"]);
    expect(result.total).toBe(5);
  });

  it("resuelve el subárbol una sola vez por búsqueda, sin una lectura por descendiente", async () => {
    const categories = new CountingCategoryRepository(await hierarchy());
    const repository = new InMemoryArticleRepository("catalogo-test");

    for (const seed of branches()) {
      await repository.insert(articleIn(seed));
    }

    const queries = new ArticleQueries(
      repository,
      new InMemoryCompatibilityRepository("catalogo-test"),
      categories,
    );

    await queries.search({ categoryId: "cat-disp", page: { limit: 1 } });

    expect(categories.findSubtreeCalls).toBe(1);

    // Un pedido sin filtro de categoría no lee el puerto de categorías (S12).
    await queries.search({});

    expect(categories.findSubtreeCalls).toBe(1);
  });
});
