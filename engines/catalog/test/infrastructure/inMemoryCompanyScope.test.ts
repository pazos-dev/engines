import { describe, expect, it } from "vitest";

import { ArticleStaleError } from "../../src/core/application/article/articleErrors.js";
import { ServiceStaleError } from "../../src/core/application/service/serviceErrors.js";
import { InvalidCategoryError } from "../../src/core/domain/category/categoryErrors.js";
import Article from "../../src/core/domain/article/article.js";
import Attribute from "../../src/core/domain/attribute/attribute.js";
import Category from "../../src/core/domain/category/category.js";
import Compatibility from "../../src/core/domain/compatibility/compatibility.js";
import Service from "../../src/core/domain/service/service.js";
import ServiceVariant from "../../src/core/domain/service/serviceVariant.js";
import { InvalidCompanyIdError } from "../../src/core/domain/shared/companyId.js";
import InMemoryArticleRepository from "../../src/infrastructure/inMemoryArticleRepository.js";
import InMemoryAttributeRepository from "../../src/infrastructure/inMemoryAttributeRepository.js";
import InMemoryCategoryRepository from "../../src/infrastructure/inMemoryCategoryRepository.js";
import InMemoryCompatibilityRepository from "../../src/infrastructure/inMemoryCompatibilityRepository.js";
import InMemoryServiceRepository from "../../src/infrastructure/inMemoryServiceRepository.js";

const ALFA = "alfa";
const BETA = "beta";

/** Captura el rechazo: los casos distinguen la clase y el código del error. */
const rejectionOf = async (operation: () => unknown): Promise<unknown> => {
  try {
    await operation();
  } catch (error) {
    return error;
  }

  throw new Error("se esperaba un rechazo");
};

/** Los cinco adaptadores en memoria, todos con la misma firma de compañía. */
const repositories: readonly (readonly [string, (companyId: string) => unknown])[] = [
  ["InMemoryAttributeRepository", (companyId) => new InMemoryAttributeRepository(companyId)],
  ["InMemoryCategoryRepository", (companyId) => new InMemoryCategoryRepository(companyId)],
  ["InMemoryArticleRepository", (companyId) => new InMemoryArticleRepository(companyId)],
  [
    "InMemoryCompatibilityRepository",
    (companyId) => new InMemoryCompatibilityRepository(companyId),
  ],
  ["InMemoryServiceRepository", (companyId) => new InMemoryServiceRepository(companyId)],
];

/** Un artículo simple con una variante: el mínimo que acepta el dominio. */
const articleOf = (name: string): Article =>
  new Article({
    id: "p-1",
    name,
    category: new Category("cat-1", "Ropa"),
    attributes: [],
    variants: [{ id: "v-1", name: "Única", sku: "SKU-1", attributes: [] }],
  });

/** Un enunciado con el mismo id y la misma firma: la unicidad es por compañía. */
const statementOf = (effect: "include" | "exclude"): Compatibility =>
  new Compatibility({
    id: "c-1",
    articleId: "p-1",
    effect,
    target: [{ attributeId: "a-marca", value: "Apple" }],
  });

/** Un servicio con hijos: variante, categoría de repuesto y repuesto. */
const serviceOf = (name: string): Service =>
  new Service({
    id: "s-1",
    name,
    categoryId: "cat-1",
    variants: [
      new ServiceVariant({
        id: "sv-1",
        name: "Única",
        target: [{ attributeId: "a-marca", value: "Apple" }],
      }),
    ],
    spareCategoryIds: ["cat-1"],
    sparePartIds: ["p-1"],
  });

describe("Aislamiento en memoria por compañía", () => {
  it.each(repositories)("%s rechaza la compañía vacía o en blanco", async (_name, build) => {
    for (const companyId of ["", "   "]) {
      const error = await rejectionOf(() => build(companyId));

      expect(error).toBeInstanceOf(InvalidCompanyIdError);
      expect((error as { code?: string }).code).toBe("COMPANY_ID_INVALID");
    }
  });

  it("dos repositorios de atributos con el mismo id no se ven entre sí", async () => {
    const alfa = new InMemoryAttributeRepository(ALFA);
    const beta = new InMemoryAttributeRepository(BETA);

    await alfa.save(new Attribute("a-marca", "Marca alfa"));
    await beta.save(new Attribute("a-marca", "Marca beta"));

    expect((await alfa.findById("a-marca"))?.name).toBe("Marca alfa");
    expect((await beta.findById("a-marca"))?.name).toBe("Marca beta");
    expect((await alfa.findAll()).map((attribute) => attribute.name)).toEqual(["Marca alfa"]);

    await alfa.remove("a-marca");

    expect(await alfa.findById("a-marca")).toBeNull();
    expect((await beta.findById("a-marca"))?.name).toBe("Marca beta");
  });

  it("dos repositorios de categorías con el mismo id no se ven entre sí", async () => {
    const alfa = new InMemoryCategoryRepository(ALFA);
    const beta = new InMemoryCategoryRepository(BETA);

    await alfa.save(new Category("cat-raiz", "Raíz alfa", ["a-marca"]));
    await alfa.save(new Category("cat-1", "Ropa alfa", ["a-color"], { parentId: "cat-raiz" }));
    await beta.save(new Category("cat-1", "Ropa beta", ["a-color"]));

    expect((await alfa.findById("cat-1"))?.name).toBe("Ropa alfa");
    expect((await beta.findById("cat-1"))?.name).toBe("Ropa beta");
    expect((await alfa.findAll()).map((each) => each.id)).toEqual(["cat-1", "cat-raiz"]);
    expect((await beta.search({ offset: 0, limit: 10 })).items.map((each) => each.name)).toEqual([
      "Ropa beta",
    ]);
    expect((await alfa.findSubtree("cat-raiz")).map((each) => each.id)).toEqual([
      "cat-raiz",
      "cat-1",
    ]);
    expect(await beta.findSubtree("cat-raiz")).toEqual([]);

    // El padre que solo existe en alfa no se puede usar desde beta.
    const error = await rejectionOf(() =>
      beta.save(new Category("cat-hija", "Hija", [], { parentId: "cat-raiz" })),
    );

    expect(error).toBeInstanceOf(InvalidCategoryError);
    expect((error as { code?: string }).code).toBe("CATEGORY_INVALID");

    await alfa.remove("cat-1");

    expect(await alfa.findById("cat-1")).toBeNull();
    expect((await beta.findById("cat-1"))?.name).toBe("Ropa beta");
  });

  it("dos repositorios de artículos con el mismo id y sku no se ven entre sí", async () => {
    const alfa = new InMemoryArticleRepository(ALFA);
    const beta = new InMemoryArticleRepository(BETA);

    await alfa.insert(articleOf("Remera alfa"));
    await beta.insert(articleOf("Remera beta"));

    expect((await alfa.findById("p-1"))?.name).toBe("Remera alfa");
    expect((await beta.findById("p-1"))?.name).toBe("Remera beta");
    expect((await alfa.findByVariantSku("SKU-1"))?.name).toBe("Remera alfa");
    expect((await beta.findByVariantSku("SKU-1"))?.name).toBe("Remera beta");
    expect((await alfa.search({ offset: 0, limit: 10 })).items.map((each) => each.name)).toEqual([
      "Remera alfa",
    ]);
    expect((await alfa.findByIds(["p-1", "p-ajena"])).map((each) => each.name)).toEqual([
      "Remera alfa",
    ]);

    // La revisión es por compañía: la foto de alfa no vale en beta.
    await alfa.update(articleOf("Remera alfa nueva"), 1);

    expect((await alfa.stateOf("p-1"))?.revision).toBe(2);
    expect((await beta.stateOf("p-1"))?.revision).toBe(1);

    const stale = await rejectionOf(() => beta.update(articleOf("Remera beta nueva"), 2));

    expect(stale).toBeInstanceOf(ArticleStaleError);

    await alfa.remove("p-1");

    expect(await alfa.findById("p-1")).toBeNull();
    expect((await beta.findById("p-1"))?.name).toBe("Remera beta");
  });

  it("dos repositorios de compatibilidades con la misma firma no se ven entre sí", async () => {
    const alfa = new InMemoryCompatibilityRepository(ALFA);
    const beta = new InMemoryCompatibilityRepository(BETA);

    // Mismo id, mismo artículo y misma firma: cada compañía tiene la suya.
    await alfa.insert(statementOf("include"));
    await beta.insert(statementOf("exclude"));

    expect((await alfa.findById("c-1"))?.effect).toBe("include");
    expect((await beta.findById("c-1"))?.effect).toBe("exclude");
    expect(
      (await alfa.findMatching([{ attributeId: "a-marca", value: "Apple" }])).map(
        (each) => each.id,
      ),
    ).toEqual(["c-1"]);
    expect((await alfa.findByArticleId("p-1")).map((each) => each.effect)).toEqual(["include"]);

    await alfa.removeByArticleId("p-1");

    expect(await alfa.findByArticleId("p-1")).toEqual([]);
    expect((await beta.findByArticleId("p-1")).map((each) => each.effect)).toEqual(["exclude"]);
    expect(await alfa.findById("c-1")).toBeNull();
  });

  it("dos repositorios de servicios con el mismo id no comparten hijos ni revisiones", async () => {
    const alfa = new InMemoryServiceRepository(ALFA);
    const beta = new InMemoryServiceRepository(BETA);

    await alfa.insert(serviceOf("Cambio alfa"));
    await beta.insert(serviceOf("Cambio beta"));

    expect((await alfa.findById("s-1"))?.name).toBe("Cambio alfa");
    expect((await beta.findById("s-1"))?.name).toBe("Cambio beta");
    expect((await alfa.findAll()).map((each) => each.name)).toEqual(["Cambio alfa"]);
    expect((await beta.stateOf("s-1"))?.revision).toBe(1);

    await alfa.update(serviceOf("Cambio alfa nuevo"), 1);

    expect((await alfa.stateOf("s-1"))?.revision).toBe(2);
    expect((await beta.stateOf("s-1"))?.revision).toBe(1);

    const stale = await rejectionOf(() => beta.update(serviceOf("Cambio beta nuevo"), 2));

    expect(stale).toBeInstanceOf(ServiceStaleError);

    await alfa.remove("s-1");

    expect(await alfa.findById("s-1")).toBeNull();
    expect((await beta.findById("s-1"))?.name).toBe("Cambio beta");
    expect((await beta.findById("s-1"))?.sparePartIds).toEqual(["p-1"]);
  });
});
