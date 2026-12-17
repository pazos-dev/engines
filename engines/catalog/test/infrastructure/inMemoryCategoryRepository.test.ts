import { describe, expect, it } from "vitest";

import Category from "../../src/core/domain/category/category.js";
import { InvalidCategoryError } from "../../src/core/domain/category/categoryErrors.js";
import InMemoryCategoryRepository from "../../src/infrastructure/inMemoryCategoryRepository.js";

/** Guarda las categorías dadas y devuelve el adaptador real ya cargado. */
const repositoryWith = async (
  categories: readonly Category[],
): Promise<InMemoryCategoryRepository> => {
  const repository = new InMemoryCategoryRepository("catalogo-test");

  for (const category of categories) {
    await repository.save(category);
  }

  return repository;
};

/** Los ids de una página, en el orden en que salieron. */
const idsOf = (
  page: Awaited<ReturnType<InMemoryCategoryRepository["search"]>>,
): readonly string[] => page.items.map((category) => category.id);

describe("InMemoryCategoryRepository", () => {
  it("guarda y encuentra una categoría por id", async () => {
    const repository = new InMemoryCategoryRepository("catalogo-test");
    const category = new Category("cat-1", "Carnes");

    await repository.save(category);

    const found = await repository.findById("cat-1");
    expect(found?.name).toBe("Carnes");
    expect(found?.attributeIds).toEqual([]);
    expect(found?.parentId).toBeNull();
  });

  it("devuelve null cuando no la tiene", async () => {
    expect(await new InMemoryCategoryRepository("catalogo-test").findById("cat-1")).toBeNull();
  });

  it("reemplaza la categoría que ya tenía ese id", async () => {
    const repository = new InMemoryCategoryRepository("catalogo-test");
    await repository.save(new Category("cat-1", "Carnes"));

    const updated = new Category("cat-1", "Bebidas", ["a1"]);
    await repository.save(updated);

    const found = await repository.findById("cat-1");
    expect(found?.name).toBe("Bebidas");
    expect(found?.attributeIds).toEqual(["a1"]);
  });

  it("deja de encontrar la categoría eliminada", async () => {
    const repository = new InMemoryCategoryRepository("catalogo-test");
    await repository.save(new Category("cat-1", "Carnes"));

    await repository.remove("cat-1");

    expect(await repository.findById("cat-1")).toBeNull();
  });

  it("no falla al eliminar una categoría que no tiene", async () => {
    const repository = new InMemoryCategoryRepository("catalogo-test");

    await expect(repository.remove("cat-9")).resolves.toBeUndefined();
    expect(await repository.findById("cat-9")).toBeNull();
  });

  it("filtra por nombre sin mirar mayúsculas ni acentos", async () => {
    const repository = await repositoryWith([
      new Category("cat-1", "Celúlares"),
      new Category("cat-2", "Carnes"),
      new Category("cat-3", "CELULARES baratos"),
    ]);

    const page = await repository.search({
      text: "celu",
      offset: 0,
      limit: 20,
    });

    expect(idsOf(page)).toEqual(["cat-1", "cat-3"]);
  });

  it("ordena por nombre sin mirar mayúsculas ni acentos y desempata por id", async () => {
    const repository = await repositoryWith([
      new Category("cat-b", "ÁRBOL"),
      new Category("cat-a", "arbol"),
      new Category("cat-c", "Banana"),
      new Category("cat-d", "Zeta"),
    ]);

    const page = await repository.search({ offset: 0, limit: 20 });

    expect(idsOf(page)).toEqual(["cat-a", "cat-b", "cat-c", "cat-d"]);
  });

  it("devuelve la ventana pedida y el total de todo el filtro", async () => {
    const repository = await repositoryWith([
      new Category("cat-1", "Celúlares"),
      new Category("cat-2", "Celular barato"),
      new Category("cat-3", "CELULARES usados"),
      new Category("cat-4", "Carnes"),
    ]);

    const page = await repository.search({ text: "celu", offset: 1, limit: 1 });

    expect(idsOf(page)).toEqual(["cat-1"]);
    expect(page.total).toBe(3);
  });

  it("devuelve la página vacía y el total cuando el offset se pasa del final", async () => {
    const repository = await repositoryWith([
      new Category("cat-1", "Carnes"),
      new Category("cat-2", "Bebidas"),
    ]);

    const page = await repository.search({ offset: 10, limit: 5 });

    expect(page.items).toEqual([]);
    expect(page.total).toBe(2);
  });

  it("resuelve los atributos heredados al leer", async () => {
    const repository = await repositoryWith([
      new Category("cat-raiz", "Dispositivos", ["a-marca", "a-modelo"]),
      new Category("cat-hija", "Pantallas", ["a-pulgada"], { parentId: "cat-raiz" }),
    ]);

    const found = await repository.findById("cat-hija");

    expect(found?.parentId).toBe("cat-raiz");
    expect(found?.ownAttributeIds).toEqual(["a-pulgada"]);
    expect(found?.attributeIds).toEqual(["a-marca", "a-modelo", "a-pulgada"]);
  });

  it("propaga al hijo el atributo nuevo del padre", async () => {
    const repository = await repositoryWith([
      new Category("cat-raiz", "Dispositivos", ["a-marca"]),
      new Category("cat-hija", "Pantallas", ["a-pulgada"], { parentId: "cat-raiz" }),
    ]);

    await repository.save(new Category("cat-raiz", "Dispositivos", ["a-marca", "a-color"]));

    const found = await repository.findById("cat-hija");
    expect(found?.attributeIds).toEqual(["a-marca", "a-color", "a-pulgada"]);
  });

  it("rechaza guardar una categoría que repite un atributo heredado", async () => {
    const repository = await repositoryWith([
      new Category("cat-raiz", "Dispositivos", ["a-marca"]),
    ]);

    await expect(
      repository.save(new Category("cat-hija", "Pantallas", ["a-marca"], { parentId: "cat-raiz" })),
    ).rejects.toThrow(InvalidCategoryError);
    expect(await repository.findById("cat-hija")).toBeNull();
  });

  it("rechaza guardar una categoría que forma un ciclo", async () => {
    const repository = await repositoryWith([
      new Category("cat-a", "A"),
      new Category("cat-b", "B", [], { parentId: "cat-a" }),
    ]);

    await expect(
      repository.save(new Category("cat-a", "A", [], { parentId: "cat-b" })),
    ).rejects.toThrow(InvalidCategoryError);
    expect((await repository.findById("cat-a"))?.parentId).toBeNull();
  });

  it("rechaza guardar una categoría con un padre inexistente", async () => {
    const repository = new InMemoryCategoryRepository("catalogo-test");

    await expect(
      repository.save(new Category("cat-hija", "Pantallas", [], { parentId: "cat-fantasma" })),
    ).rejects.toThrow(expect.objectContaining({ code: "CATEGORY_INVALID" }));
    expect(await repository.findById("cat-hija")).toBeNull();
  });

  it("valida los descendientes guardados al cambiar los atributos del padre", async () => {
    const repository = await repositoryWith([
      new Category("cat-raiz", "Dispositivos", ["a-marca"]),
      new Category("cat-hija", "Pantallas", ["a-pulgada"], { parentId: "cat-raiz" }),
    ]);

    await expect(
      repository.save(new Category("cat-raiz", "Dispositivos", ["a-marca", "a-pulgada"])),
    ).rejects.toThrow(InvalidCategoryError);
    expect((await repository.findById("cat-raiz"))?.attributeIds).toEqual(["a-marca"]);
  });

  it("devuelve el subárbol completo, sin tope de profundidad", async () => {
    const repository = await repositoryWith([
      new Category("cat-raiz", "Dispositivos"),
      new Category("cat-hija", "Pantallas", [], { parentId: "cat-raiz" }),
      new Category("cat-nieta", "Pantallas táctiles", [], { parentId: "cat-hija" }),
    ]);

    const ids = async (id: string) =>
      (await repository.findSubtree(id)).map((category) => category.id);

    expect(await ids("cat-raiz")).toEqual(["cat-raiz", "cat-hija", "cat-nieta"]);
    expect(await ids("cat-hija")).toEqual(["cat-hija", "cat-nieta"]);
    expect(await ids("cat-fantasma")).toEqual([]);
  });

  it("rechaza eliminar una categoría con hijas", async () => {
    const repository = await repositoryWith([
      new Category("cat-raiz", "Dispositivos"),
      new Category("cat-hija", "Pantallas", [], { parentId: "cat-raiz" }),
    ]);

    await expect(repository.remove("cat-raiz")).rejects.toThrow(
      expect.objectContaining({ code: "CATEGORY_HAS_CHILDREN" }),
    );
    expect((await repository.findById("cat-raiz"))?.name).toBe("Dispositivos");
  });

  it("filtra por parentId: hijas directas y raíces", async () => {
    const repository = await repositoryWith([
      new Category("cat-1", "Dispositivos"),
      new Category("cat-2", "Pantallas", [], { parentId: "cat-1" }),
      new Category("cat-3", "Auriculares", [], { parentId: "cat-1" }),
      new Category("cat-4", "Pantallas táctiles", [], { parentId: "cat-2" }),
    ]);

    const children = await repository.search({ parentId: "cat-1", offset: 0, limit: 20 });
    const roots = await repository.search({ parentId: null, offset: 0, limit: 20 });

    expect(idsOf(children)).toEqual(["cat-3", "cat-2"]);
    expect(idsOf(roots)).toEqual(["cat-1"]);
  });

  it("findAll devuelve todas las categorías guardadas con su lista efectiva resuelta", async () => {
    const repository = await repositoryWith([
      new Category("cat-raiz", "Dispositivos", ["a-marca"]),
      new Category("cat-hija", "Pantallas", ["a-pulgada"], { parentId: "cat-raiz" }),
      new Category("cat-otra", "Carnes", ["a-origen"]),
    ]);

    const all = await repository.findAll();
    const byId = new Map(all.map((category) => [category.id, category]));

    expect(all.map((category) => category.id)).toEqual(["cat-hija", "cat-otra", "cat-raiz"]);
    expect(byId.get("cat-hija")?.parentId).toBe("cat-raiz");
    expect(byId.get("cat-hija")?.ownAttributeIds).toEqual(["a-pulgada"]);
    expect(byId.get("cat-hija")?.attributeIds).toEqual(["a-marca", "a-pulgada"]);
    expect(byId.get("cat-raiz")?.attributeIds).toEqual(["a-marca"]);
    expect(byId.get("cat-otra")?.attributeIds).toEqual(["a-origen"]);
  });

  it("findAll devuelve una lista vacía cuando no hay categorías", async () => {
    expect(await new InMemoryCategoryRepository("catalogo-test").findAll()).toEqual([]);
  });
});
