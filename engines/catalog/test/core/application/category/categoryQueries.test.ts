import { describe, expect, it } from "vitest";

import { InvalidPageError } from "../../../../src/core/application/category/categoryErrors.js";
import CategoryQueries from "../../../../src/core/application/category/categoryQueries.js";
import type { CategorySearchResult } from "../../../../src/core/application/category/categoryQueries.js";
import Category from "../../../../src/core/domain/category/category.js";
import InMemoryCategoryRepository from "../../../../src/infrastructure/inMemoryCategoryRepository.js";

/** Una categoría de partida: la consulta solo lee nombres y ids. */
interface Seed {
  id: string;
  name: string;
  parentId?: string;
  attributes?: readonly string[];
}

/** El adaptador real y las categorías que ya viven en él. */
interface Scenario {
  repository: InMemoryCategoryRepository;
  queries: CategoryQueries;
  categories: readonly Category[];
}

const scenario = async (seeds: readonly Seed[]): Promise<Scenario> => {
  const repository = new InMemoryCategoryRepository("catalogo-test");
  const categories = seeds.map(
    (seed) =>
      new Category(seed.id, seed.name, seed.attributes ?? [], {
        parentId: seed.parentId ?? null,
      }),
  );

  for (const category of categories) {
    await repository.save(category);
  }

  return { repository, queries: new CategoryQueries(repository), categories };
};

/** 25 categorías numeradas: alcanzan para dos páginas y para una vacía. */
const manySeeds = (count: number): readonly Seed[] =>
  Array.from({ length: count }, (_, index) => {
    const number = String(index + 1).padStart(2, "0");

    return { id: `cat-${number}`, name: `Categoría ${number}` };
  });

/** Los ids de una página, en el orden en que salieron. */
const idsOf = (result: CategorySearchResult): readonly string[] =>
  result.items.map((category) => category.id);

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

describe("CategoryQueries", () => {
  it("devuelve la primera página por defecto: offset 0 y límite 20", async () => {
    const { queries } = await scenario(manySeeds(25));

    const result = await queries.search({});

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
      { id: "cat-1", name: "Celulares" },
      { id: "cat-2", name: "Carnes" },
      { id: "cat-3", name: "CELULARES baratos" },
    ]);

    const result = await queries.search({ text: "celu" });

    expect(result.total).toBe(2);
    expect(idsOf(result)).toEqual(["cat-1", "cat-3"]);
  });

  it("devuelve la página siguiente con el offset pedido", async () => {
    const { queries } = await scenario(manySeeds(25));

    const result = await queries.search({ page: { offset: 20 } });

    expect(result.offset).toBe(20);
    expect(result.limit).toBe(20);
    expect(result.total).toBe(25);
    expect(idsOf(result)).toEqual(["cat-21", "cat-22", "cat-23", "cat-24", "cat-25"]);
  });

  it("devuelve una página vacía cuando se pasa del total, sin tocar el total", async () => {
    const { queries } = await scenario(manySeeds(25));

    const result = await queries.search({ page: { offset: 100 } });

    expect(result.items).toEqual([]);
    expect(result.total).toBe(25);
    expect(result.offset).toBe(100);
  });

  it("filtra por nombre sin mirar mayúsculas ni acentos", async () => {
    const { queries } = await scenario([
      { id: "cat-1", name: "Celúlares" },
      { id: "cat-2", name: "Carnes" },
    ]);

    const result = await queries.search({ text: "celu" });

    expect(idsOf(result)).toEqual(["cat-1"]);
    expect(result.total).toBe(1);
  });

  it("ordena por nombre sin mirar mayúsculas ni acentos y desempata por id", async () => {
    const { queries } = await scenario([
      { id: "cat-b", name: "ÁRBOL" },
      { id: "cat-a", name: "arbol" },
      { id: "cat-c", name: "Banana" },
      { id: "cat-d", name: "Zeta" },
    ]);

    const result = await queries.search({});

    expect(idsOf(result)).toEqual(["cat-a", "cat-b", "cat-c", "cat-d"]);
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

  it("no muta el repositorio: las categorías siguen siendo las mismas", async () => {
    const { repository, queries, categories } = await scenario(manySeeds(25));

    const first = await queries.search({ text: "categoria 1" });
    const second = await queries.search({ text: "categoria 1" });

    expect(idsOf(second)).toEqual(idsOf(first));
    for (const category of categories) {
      const stored = await repository.findById(category.id);
      expect(stored?.name).toBe(category.name);
      expect(stored?.attributeIds).toEqual(category.attributeIds);
    }
  });

  it("filtra solo las hijas directas de una categoría", async () => {
    const { queries } = await scenario([
      { id: "cat-1", name: "Dispositivos" },
      { id: "cat-2", name: "Pantallas", parentId: "cat-1" },
      { id: "cat-3", name: "Auriculares", parentId: "cat-1" },
      { id: "cat-4", name: "Pantallas táctiles", parentId: "cat-2" },
    ]);

    const result = await queries.search({ parentId: "cat-1" });

    expect(idsOf(result)).toEqual(["cat-3", "cat-2"]);
    expect(result.total).toBe(2);
  });

  it("con parentId null devuelve solo las raíces", async () => {
    const { queries } = await scenario([
      { id: "cat-1", name: "Dispositivos" },
      { id: "cat-2", name: "Pantallas", parentId: "cat-1" },
      { id: "cat-3", name: "Carnes" },
    ]);

    const result = await queries.search({ parentId: null });

    expect(idsOf(result)).toEqual(["cat-3", "cat-1"]);
    expect(result.total).toBe(2);
  });

  it("combina parentId con text y devuelve una ventana vacía si no hay coincidencias", async () => {
    const { queries } = await scenario([
      { id: "cat-1", name: "Dispositivos" },
      { id: "cat-2", name: "Celulares", parentId: "cat-1" },
      { id: "cat-3", name: "Carnes", parentId: "cat-1" },
    ]);

    const result = await queries.search({ parentId: "cat-1", text: "celu" });

    expect(idsOf(result)).toEqual(["cat-2"]);
    expect(result.total).toBe(1);
  });

  it("devuelve las categorías encontradas con su lista efectiva", async () => {
    const { queries } = await scenario([
      { id: "cat-1", name: "Dispositivos", attributes: ["a-marca"] },
      { id: "cat-2", name: "Pantallas", parentId: "cat-1", attributes: ["a-pulgada"] },
    ]);

    const result = await queries.search({ parentId: "cat-1" });

    expect(result.items[0]?.attributeIds).toEqual(["a-marca", "a-pulgada"]);
    expect(result.items[0]?.ownAttributeIds).toEqual(["a-pulgada"]);
  });

  it("un parentId inexistente devuelve ventana vacía con total 0", async () => {
    const { queries } = await scenario([{ id: "cat-1", name: "Dispositivos" }]);

    const result = await queries.search({ parentId: "cat-fantasma" });

    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
  });
});

describe("CategoryQueries: jerarquía anidada (S14)", () => {
  it("sin rootId devuelve el bosque completo con los descendientes anidados", async () => {
    const { queries } = await scenario([
      { id: "cat-disp", name: "Dispositivos" },
      { id: "cat-pant", name: "Pantallas", parentId: "cat-disp" },
      { id: "cat-tact", name: "Pantallas táctiles", parentId: "cat-pant" },
      { id: "cat-auri", name: "Auriculares", parentId: "cat-disp" },
      { id: "cat-carnes", name: "Carnes" },
    ]);

    const forest = await queries.hierarchy();

    expect(forest.map((node) => node.category.id)).toEqual(["cat-carnes", "cat-disp"]);
    expect(forest[1]?.children.map((node) => node.category.id)).toEqual(["cat-auri", "cat-pant"]);
    expect(forest[1]?.children[1]?.children.map((node) => node.category.id)).toEqual(["cat-tact"]);
    expect(forest[1]?.children[1]?.children[0]?.children).toEqual([]);
  });

  it("ordena raíces y hermanas por nombre plegado y desempata por id", async () => {
    const { queries } = await scenario([
      { id: "cat-raiz", name: "Dispositivos" },
      { id: "cat-b", name: "ÁRBOL", parentId: "cat-raiz" },
      { id: "cat-a", name: "arbol", parentId: "cat-raiz" },
      { id: "cat-c", name: "Banana", parentId: "cat-raiz" },
      { id: "cat-z", name: "Zeta" },
      { id: "cat-m", name: "Árbol" },
    ]);

    const forest = await queries.hierarchy();

    expect(forest.map((node) => node.category.id)).toEqual(["cat-m", "cat-raiz", "cat-z"]);
    expect(forest[1]?.children.map((node) => node.category.id)).toEqual([
      "cat-a",
      "cat-b",
      "cat-c",
    ]);
  });

  it("resuelve los atributos efectivos y propios de las categorías anidadas", async () => {
    const { queries } = await scenario([
      { id: "cat-disp", name: "Dispositivos", attributes: ["a-marca"] },
      {
        id: "cat-pant",
        name: "Pantallas",
        parentId: "cat-disp",
        attributes: ["a-pulgada"],
      },
      {
        id: "cat-tact",
        name: "Pantallas táctiles",
        parentId: "cat-pant",
        attributes: ["a-tactil"],
      },
    ]);

    const forest = await queries.hierarchy();
    const tactil = forest[0]?.children[0]?.children[0]?.category;

    expect(tactil?.parentId).toBe("cat-pant");
    expect(tactil?.ownAttributeIds).toEqual(["a-tactil"]);
    expect(tactil?.attributeIds).toEqual(["a-marca", "a-pulgada", "a-tactil"]);
  });

  it("con rootId devuelve el subárbol en un único nodo raíz", async () => {
    const { queries } = await scenario([
      { id: "cat-disp", name: "Dispositivos" },
      { id: "cat-pant", name: "Pantallas", parentId: "cat-disp" },
      { id: "cat-tact", name: "Pantallas táctiles", parentId: "cat-pant" },
      { id: "cat-auri", name: "Auriculares", parentId: "cat-disp" },
    ]);

    const subtree = await queries.hierarchy({ rootId: "cat-pant" });

    expect(subtree.map((node) => node.category.id)).toEqual(["cat-pant"]);
    expect(subtree[0]?.children.map((node) => node.category.id)).toEqual(["cat-tact"]);
  });

  it("un rootId inexistente devuelve una lista vacía", async () => {
    const { queries } = await scenario([{ id: "cat-1", name: "Dispositivos" }]);

    expect(await queries.hierarchy({ rootId: "cat-fantasma" })).toEqual([]);
  });

  it("no muta el repositorio: las categorías siguen siendo las mismas", async () => {
    const { repository, queries, categories } = await scenario([
      { id: "cat-disp", name: "Dispositivos", attributes: ["a-marca"] },
      {
        id: "cat-pant",
        name: "Pantallas",
        parentId: "cat-disp",
        attributes: ["a-pulgada"],
      },
    ]);

    const before = await Promise.all(
      categories.map((category) => repository.findById(category.id)),
    );
    const first = await queries.hierarchy();
    const second = await queries.hierarchy();
    const subtree = await queries.hierarchy({ rootId: "cat-pant" });

    expect(second).toEqual(first);
    expect(subtree).toHaveLength(1);
    for (const [index, category] of categories.entries()) {
      const stored = await repository.findById(category.id);
      const previous = before[index];

      expect(stored?.name).toBe(category.name);
      expect(stored?.name).toBe(previous?.name);
      expect(stored?.parentId).toBe(category.parentId);
      expect(stored?.parentId).toBe(previous?.parentId);
      expect(stored?.attributeIds).toEqual(previous?.attributeIds);
      expect(stored?.ownAttributeIds).toEqual(previous?.ownAttributeIds);
    }
  });
});
