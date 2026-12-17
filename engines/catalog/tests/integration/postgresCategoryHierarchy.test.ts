import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import CategoryQueries from "../../src/core/application/category/categoryQueries.js";
import Article from "../../src/core/domain/article/article.js";
import Attribute from "../../src/core/domain/attribute/attribute.js";
import Category from "../../src/core/domain/category/category.js";
import {
  CategoryHasChildrenError,
  InvalidCategoryError,
} from "../../src/core/domain/category/categoryErrors.js";
import type { CategoryTreeNode } from "../../src/core/domain/category/categoryTree.js";
import InMemoryCategoryRepository from "../../src/infrastructure/inMemoryCategoryRepository.js";
import { PostgresConstraintError, schemaNameOf } from "../../src/postgres/index.js";
import { causeCodeOf, rejectionOf } from "./codeOf.js";
import { openHarness, type PostgresHarness } from "./postgresHarness.js";

/** Los ids de una lista de categorías, en el orden en que salieron. */
const idsOf = (categories: readonly Category[]): readonly string[] =>
  categories.map((category) => category.id);

/** Forma plana del árbol: todo lo observable, sin depender de la clase. */
interface TreeShape {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly attributeIds: readonly string[];
  readonly ownAttributeIds: readonly string[];
  readonly children: readonly TreeShape[];
}

const shapeOf = (nodes: readonly CategoryTreeNode[]): readonly TreeShape[] =>
  nodes.map((node) => ({
    id: node.category.id,
    name: node.category.name,
    parentId: node.category.parentId,
    attributeIds: node.category.attributeIds,
    ownAttributeIds: node.category.ownAttributeIds,
    children: shapeOf(node.children),
  }));

/** Una semilla de categoría para armar el mismo árbol en los dos adaptadores. */
interface HierarchySeed {
  readonly id: string;
  readonly name: string;
  readonly parentId?: string;
  readonly attribute: string;
}

describe("PostgresCategoryRepository: jerarquía de categorías", () => {
  let harness: PostgresHarness;
  let categoriesSchema: string;

  beforeAll(async () => {
    harness = await openHarness("jerarquia");
    categoriesSchema = schemaNameOf(harness.catalogName, "categories");
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await harness.reset();
  });

  /** Guarda un atributo por nombre, con id `a-<nombre>`. */
  const saveAttributes = async (...names: readonly string[]): Promise<void> => {
    for (const name of names) {
      await harness.attributes.save(new Attribute(`a-${name}`, name));
    }
  };

  it("resuelve los atributos efectivos de la raíz a la categoría en una cadena profunda", async () => {
    // Más de cinco niveles: la cadena no tiene tope fijo (S3, S13).
    const levels = 8;
    const names = Array.from({ length: levels }, (_, level) => `n${level}`);

    await saveAttributes(...names);

    for (const [level, name] of names.entries()) {
      await harness.categories.save(
        new Category(`cat-${level}`, `Nivel ${level}`, [`a-${name}`], {
          parentId: level === 0 ? null : `cat-${level - 1}`,
        }),
      );
    }

    const leaf = await harness.categories.findById(`cat-${levels - 1}`);

    expect(leaf?.parentId).toBe(`cat-${levels - 2}`);
    expect(leaf?.ownAttributeIds).toEqual([`a-${names[levels - 1]}`]);
    expect(leaf?.attributeIds).toEqual(names.map((name) => `a-${name}`));
  });

  it("devuelve el subárbol completo, sin tope de profundidad y con la lista efectiva resuelta", async () => {
    const names = ["raiz", "a", "b", "c", "d", "e", "f", "hermana"];

    await saveAttributes(...names);
    await harness.categories.save(new Category("cat-raiz", "Raíz", ["a-raiz"]));
    await harness.categories.save(new Category("cat-a", "A", ["a-a"], { parentId: "cat-raiz" }));
    await harness.categories.save(
      new Category("cat-hermana", "Hermana", ["a-hermana"], { parentId: "cat-raiz" }),
    );

    // Seis niveles debajo de la raíz: el subárbol no se corta en un tope fijo (S13).
    const chain = ["b", "c", "d", "e", "f"];
    let parentId = "cat-a";
    for (const name of chain) {
      await harness.categories.save(
        new Category(`cat-${name}`, name.toUpperCase(), [`a-${name}`], { parentId }),
      );
      parentId = `cat-${name}`;
    }

    const subtree = await harness.categories.findSubtree("cat-raiz");

    expect(idsOf(subtree)).toEqual([
      "cat-raiz",
      "cat-a",
      "cat-hermana",
      "cat-b",
      "cat-c",
      "cat-d",
      "cat-e",
      "cat-f",
    ]);

    const leaf = subtree.find((category) => category.id === "cat-f");

    expect(leaf?.parentId).toBe("cat-e");
    expect(leaf?.ownAttributeIds).toEqual(["a-f"]);
    expect(leaf?.attributeIds).toEqual(["a-raiz", "a-a", "a-b", "a-c", "a-d", "a-e", "a-f"]);

    expect(idsOf(await harness.categories.findSubtree("cat-hermana"))).toEqual(["cat-hermana"]);
    expect(await harness.categories.findSubtree("cat-fantasma")).toEqual([]);
  });

  it("filtra la búsqueda por parentId y resuelve los atributos efectivos de la ventana", async () => {
    await saveAttributes("marca", "pulgada", "color");
    await harness.categories.save(new Category("cat-disp", "Dispositivos", ["a-marca"]));
    await harness.categories.save(
      new Category("cat-pant", "Pantallas", ["a-pulgada"], { parentId: "cat-disp" }),
    );
    await harness.categories.save(
      new Category("cat-auri", "Auriculares", ["a-color"], { parentId: "cat-disp" }),
    );
    await harness.categories.save(
      new Category("cat-tact", "Pantallas táctiles", [], { parentId: "cat-pant" }),
    );

    const roots = await harness.categories.search({ parentId: null, offset: 0, limit: 20 });

    expect(idsOf(roots.items)).toEqual(["cat-disp"]);
    expect(roots.total).toBe(1);
    expect(roots.items[0]?.attributeIds).toEqual(["a-marca"]);

    const children = await harness.categories.search({
      parentId: "cat-disp",
      offset: 0,
      limit: 20,
    });

    expect(idsOf(children.items)).toEqual(["cat-auri", "cat-pant"]);
    expect(children.total).toBe(2);

    const pantallas = children.items.find((category) => category.id === "cat-pant");

    expect(pantallas?.parentId).toBe("cat-disp");
    expect(pantallas?.ownAttributeIds).toEqual(["a-pulgada"]);
    expect(pantallas?.attributeIds).toEqual(["a-marca", "a-pulgada"]);

    const filtered = await harness.categories.search({
      parentId: "cat-disp",
      text: "pant",
      offset: 0,
      limit: 20,
    });

    expect(idsOf(filtered.items)).toEqual(["cat-pant"]);
    expect(filtered.total).toBe(1);

    const missing = await harness.categories.search({
      parentId: "cat-fantasma",
      offset: 0,
      limit: 20,
    });

    expect(missing.items).toEqual([]);
    expect(missing.total).toBe(0);
  });

  it("rechaza guardar una categoría que repite un atributo heredado", async () => {
    await saveAttributes("marca");
    await harness.categories.save(new Category("cat-raiz", "Dispositivos", ["a-marca"]));

    const error = await rejectionOf(
      harness.categories.save(
        new Category("cat-hija", "Pantallas", ["a-marca"], { parentId: "cat-raiz" }),
      ),
    );

    expect(error).toBeInstanceOf(InvalidCategoryError);
    expect((error as { code?: string }).code).toBe("CATEGORY_INVALID");
    expect((error as Error).message).toMatch(/a-marca/);
    expect(await harness.categories.findById("cat-hija")).toBeNull();
  });

  it("rechaza el cambio del padre que haría que una descendiente redeclare lo heredado", async () => {
    await saveAttributes("marca", "color", "pulgada");
    await harness.categories.save(new Category("cat-raiz", "Dispositivos", ["a-marca"]));
    await harness.categories.save(
      new Category("cat-hija", "Pantallas", ["a-color"], { parentId: "cat-raiz" }),
    );
    await harness.categories.save(
      new Category("cat-nieta", "Pantallas táctiles", ["a-pulgada"], { parentId: "cat-hija" }),
    );

    // La nieta está a dos niveles: la validación recorre el subárbol entero (S6).
    const error = await rejectionOf(
      harness.categories.save(new Category("cat-raiz", "Dispositivos", ["a-marca", "a-pulgada"])),
    );

    expect(error).toBeInstanceOf(InvalidCategoryError);
    expect((error as { code?: string }).code).toBe("CATEGORY_INVALID");
    expect((error as Error).message).toMatch(/a-pulgada/);

    // Nada quedó escrito: la raíz conserva su lista y la nieta su nombre.
    expect((await harness.categories.findById("cat-raiz"))?.attributeIds).toEqual(["a-marca"]);
    expect((await harness.categories.findById("cat-nieta"))?.name).toBe("Pantallas táctiles");
    expect((await harness.categories.findById("cat-nieta"))?.attributeIds).toEqual([
      "a-marca",
      "a-color",
      "a-pulgada",
    ]);
  });

  it("rechaza guardar una categoría que formaría un ciclo", async () => {
    await harness.categories.save(new Category("cat-a", "A"));
    await harness.categories.save(new Category("cat-b", "B", [], { parentId: "cat-a" }));
    await harness.categories.save(new Category("cat-c", "C", [], { parentId: "cat-b" }));

    const descendant = await rejectionOf(
      harness.categories.save(new Category("cat-a", "A", [], { parentId: "cat-c" })),
    );
    const self = await rejectionOf(
      harness.categories.save(new Category("cat-a", "A", [], { parentId: "cat-a" })),
    );

    expect(descendant).toBeInstanceOf(InvalidCategoryError);
    expect((descendant as { code?: string }).code).toBe("CATEGORY_INVALID");
    expect(self).toBeInstanceOf(InvalidCategoryError);
    expect((self as { code?: string }).code).toBe("CATEGORY_INVALID");
    expect((await harness.categories.findById("cat-a"))?.parentId).toBeNull();
  });

  it("rechaza guardar una categoría con un padre que no está guardado", async () => {
    const error = await rejectionOf(
      harness.categories.save(
        new Category("cat-hija", "Pantallas", [], { parentId: "cat-fantasma" }),
      ),
    );

    expect(error).toBeInstanceOf(InvalidCategoryError);
    expect((error as { code?: string }).code).toBe("CATEGORY_INVALID");
    expect(await harness.categories.findById("cat-hija")).toBeNull();
  });

  it("rechaza eliminar una categoría con subcategorías", async () => {
    await harness.categories.save(new Category("cat-raiz", "Dispositivos"));
    await harness.categories.save(
      new Category("cat-hija", "Pantallas", [], { parentId: "cat-raiz" }),
    );

    const error = await rejectionOf(harness.categories.remove("cat-raiz"));

    expect(error).toBeInstanceOf(CategoryHasChildrenError);
    expect((error as { code?: string }).code).toBe("CATEGORY_HAS_CHILDREN");
    expect((await harness.categories.findById("cat-raiz"))?.name).toBe("Dispositivos");

    // La hoja, que no tiene hijas, sí se puede quitar.
    await expect(harness.categories.remove("cat-hija")).resolves.toBeUndefined();
    expect(await harness.categories.findById("cat-hija")).toBeNull();
  });

  it("sigue rechazando la baja de una categoría que usan artículos", async () => {
    const brand = new Attribute("a-marca", "Marca");
    const phones = new Category("cat-cel", "Celulares", ["a-marca"]);

    await harness.attributes.save(brand);
    await harness.categories.save(phones);
    await harness.articles.insert(
      new Article({
        id: "p-1",
        name: "Celular",
        category: phones,
        attributes: [brand],
        values: [{ attributeId: "a-marca", value: "Apple" }],
        variants: [{ id: "v-1", name: "Celular", sku: "CEL-1", attributes: [] }],
      }),
    );

    const error = await rejectionOf(harness.categories.remove("cat-cel"));

    expect(error).toBeInstanceOf(PostgresConstraintError);
    expect((error as { code?: string }).code).toBe("POSTGRES_CONSTRAINT");
    expect(causeCodeOf(error)).toBe("23503");
    expect((error as Error).message).toBe(
      "la categoría cat-cel todavía tiene artículos: no se puede quitar mientras la usen",
    );
  });

  /** Arma un bosque con una cadena profunda en los dos adaptadores a la vez. */
  const seedHierarchy = async () => {
    const seeds: readonly HierarchySeed[] = [
      { id: "cat-otros", name: "Otros", attribute: "origen" },
      { id: "cat-disp", name: "Dispositivos", attribute: "marca" },
      { id: "cat-a", name: "A", parentId: "cat-disp", attribute: "a" },
      { id: "cat-hermana", name: "Hermana", parentId: "cat-disp", attribute: "hermana" },
      { id: "cat-b", name: "B", parentId: "cat-a", attribute: "b" },
      { id: "cat-c", name: "C", parentId: "cat-b", attribute: "c" },
      { id: "cat-d", name: "D", parentId: "cat-c", attribute: "d" },
      { id: "cat-e", name: "E", parentId: "cat-d", attribute: "e" },
      { id: "cat-f", name: "F", parentId: "cat-e", attribute: "f" },
      { id: "cat-g", name: "G", parentId: "cat-f", attribute: "g" },
    ];

    await saveAttributes(...seeds.map((seed) => seed.attribute));
    const memory = new InMemoryCategoryRepository("catalogo-test");

    for (const seed of seeds) {
      const category = new Category(seed.id, seed.name, [`a-${seed.attribute}`], {
        parentId: seed.parentId ?? null,
      });

      await harness.categories.save(category);
      await memory.save(category);
    }

    return {
      postgres: new CategoryQueries(harness.categories),
      memory: new CategoryQueries(memory),
    };
  };

  it("la jerarquía coincide con el adaptador en memoria en un bosque con cadena profunda", async () => {
    const { postgres, memory } = await seedHierarchy();

    const postgresForest = await postgres.hierarchy();
    const memoryForest = await memory.hierarchy();

    expect(shapeOf(postgresForest)).toEqual(shapeOf(memoryForest));
    expect(shapeOf(postgresForest).map((node) => node.id)).toEqual(["cat-disp", "cat-otros"]);

    const dispositives = shapeOf(postgresForest)[0];

    expect(dispositives?.children.map((node) => node.id)).toEqual(["cat-a", "cat-hermana"]);

    // Siete niveles debajo de la raíz: el árbol no se corta en un tope fijo (S14).
    let leaf = dispositives;
    while (leaf !== undefined && leaf.children.length > 0) {
      leaf = leaf.children[0];
    }

    expect(leaf?.id).toBe("cat-g");
    expect(leaf?.ownAttributeIds).toEqual(["a-g"]);
    expect(leaf?.attributeIds).toEqual([
      "a-marca",
      "a-a",
      "a-b",
      "a-c",
      "a-d",
      "a-e",
      "a-f",
      "a-g",
    ]);
  });

  it("con rootId el subárbol coincide con memoria y queda en un único nodo raíz", async () => {
    const { postgres, memory } = await seedHierarchy();

    const postgresSubtree = await postgres.hierarchy({ rootId: "cat-c" });
    const memorySubtree = await memory.hierarchy({ rootId: "cat-c" });

    expect(shapeOf(postgresSubtree)).toEqual(shapeOf(memorySubtree));
    expect(shapeOf(postgresSubtree).map((node) => node.id)).toEqual(["cat-c"]);
    expect(shapeOf(postgresSubtree)[0]?.children.map((node) => node.id)).toEqual(["cat-d"]);

    const dispositives = await postgres.hierarchy({ rootId: "cat-disp" });

    expect(shapeOf(dispositives).map((node) => node.id)).toEqual(["cat-disp"]);
  });

  it("un rootId inexistente devuelve una lista vacía como en memoria", async () => {
    const { postgres, memory } = await seedHierarchy();

    expect(await postgres.hierarchy({ rootId: "cat-fantasma" })).toEqual([]);
    expect(await memory.hierarchy({ rootId: "cat-fantasma" })).toEqual([]);
  });

  it("persiste solo los atributos propios y el padre, no la lista efectiva", async () => {
    await saveAttributes("marca", "pulgada");
    await harness.categories.save(new Category("cat-disp", "Dispositivos", ["a-marca"]));
    await harness.categories.save(
      new Category("cat-pant", "Pantallas", ["a-pulgada"], { parentId: "cat-disp" }),
    );

    const stored = await harness.pool.query<{
      category_id: string;
      attribute_id: string;
      position: number;
    }>(
      `select category_id, attribute_id, position
         from ${categoriesSchema}.category_attributes
        order by category_id, position`,
    );
    const parents = await harness.pool.query<{ id: string; parent_id: string | null }>(
      `select id, parent_id from ${categoriesSchema}.categories order by id`,
    );

    expect(stored.rows.map((row) => [row.category_id, row.attribute_id])).toEqual([
      ["cat-disp", "a-marca"],
      ["cat-pant", "a-pulgada"],
    ]);
    expect(parents.rows).toEqual([
      { id: "cat-disp", parent_id: null },
      { id: "cat-pant", parent_id: "cat-disp" },
    ]);

    const found = await harness.categories.findById("cat-pant");

    expect(found?.ownAttributeIds).toEqual(["a-pulgada"]);
    expect(found?.attributeIds).toEqual(["a-marca", "a-pulgada"]);
  });
});
