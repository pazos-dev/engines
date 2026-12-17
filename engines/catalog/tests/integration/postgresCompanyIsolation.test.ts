import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  ArticleNotFoundError,
  ArticleStaleError,
} from "../../src/core/application/article/articleErrors.js";
import { CategoryNotFoundError } from "../../src/core/application/category/categoryErrors.js";
import { ServiceStaleError } from "../../src/core/application/service/serviceErrors.js";
import ServiceQueries from "../../src/core/application/service/serviceQueries.js";
import { InvalidCategoryError } from "../../src/core/domain/category/categoryErrors.js";
import Attribute from "../../src/core/domain/attribute/attribute.js";
import Category from "../../src/core/domain/category/category.js";
import { PostgresConstraintError, type Catalog } from "../../src/postgres/index.js";
import codeOf, { causeCodeOf, rejectionOf } from "./codeOf.js";
import {
  articleCommandsOf,
  bareService,
  openCompanyCatalogs,
  serviceCommandsOf,
  simpleArticle,
  statementOf,
  type CompanyCatalogs,
} from "./companyScopeFixture.js";

const marca = { attributeId: "a-marca", value: "Apple" };
const modelo = { attributeId: "a-modelo", value: "15" };

describe("Aislamiento entre compañías en PostgreSQL", () => {
  let ctx: CompanyCatalogs;
  let alfa: Catalog;
  let beta: Catalog;

  beforeAll(async () => {
    ctx = await openCompanyCatalogs("aislamiento");
  });

  afterAll(async () => {
    await ctx.dropAndClose();
  });

  beforeEach(async () => {
    alfa = ctx.alfa;
    beta = ctx.beta;
    await alfa.createSchema();
  });

  it("los atributos con el mismo id no se ven entre sí", async () => {
    const fromAlfa = alfa.attributes();
    const fromBeta = beta.attributes();

    await fromAlfa.save(new Attribute("a-marca", "Marca alfa"));
    await fromBeta.save(new Attribute("a-marca", "Marca beta"));

    expect((await fromAlfa.findById("a-marca"))?.name).toBe("Marca alfa");
    expect((await fromBeta.findById("a-marca"))?.name).toBe("Marca beta");
    expect((await fromAlfa.findAll()).map((each) => each.name)).toEqual(["Marca alfa"]);

    await fromAlfa.save(new Attribute("a-marca", "Marca alfa nueva"));
    expect((await fromBeta.findById("a-marca"))?.name).toBe("Marca beta");

    await fromAlfa.remove("a-marca");
    expect(await fromAlfa.findById("a-marca")).toBeNull();
    expect((await fromBeta.findById("a-marca"))?.name).toBe("Marca beta");
  });

  it("las categorías con el mismo id y jerarquía no se ven entre sí", async () => {
    for (const [catalog, label] of [
      [alfa, "alfa"],
      [beta, "beta"],
    ] as const) {
      await catalog.attributes().save(new Attribute("a-marca", "Marca"));
      await catalog.attributes().save(new Attribute("a-color", "Color"));
      await catalog.categories().save(new Category("cat-raiz", `Raíz ${label}`, ["a-marca"]));
      const child = new Category("cat-hija", `Hija ${label}`, ["a-color"], {
        parentId: "cat-raiz",
      });
      await catalog.categories().save(child);
    }

    const fromAlfa = alfa.categories();
    const fromBeta = beta.categories();

    await fromAlfa.save(new Category("cat-solo-alfa", "Solo alfa", []));

    expect((await fromAlfa.findById("cat-hija"))?.name).toBe("Hija alfa");
    expect((await fromBeta.findById("cat-hija"))?.attributeIds).toEqual(["a-marca", "a-color"]);
    expect((await fromAlfa.findAll()).map((each) => each.name)).toContain("Raíz alfa");
    expect((await fromBeta.findAll()).map((each) => each.name)).not.toContain("Raíz alfa");

    const searched = await fromBeta.search({ text: "alfa", offset: 0, limit: 10 });
    expect(searched.items).toEqual([]);
    expect(searched.total).toBe(0);
    expect((await fromAlfa.search({ text: "alfa", offset: 0, limit: 10 })).total).toBe(3);

    expect((await fromAlfa.findSubtree("cat-raiz")).map((each) => each.name)).toEqual([
      "Raíz alfa",
      "Hija alfa",
    ]);
    expect((await fromBeta.findSubtree("cat-raiz")).map((each) => each.name)).toEqual([
      "Raíz beta",
      "Hija beta",
    ]);

    // El padre que solo existe en alfa no se puede usar desde beta.
    const parent = await rejectionOf(
      fromBeta.save(new Category("cat-cruzada", "Cruzada", [], { parentId: "cat-solo-alfa" })),
    );
    expect(parent).toBeInstanceOf(InvalidCategoryError);
    expect((parent as { code?: string }).code).toBe("CATEGORY_INVALID");

    await fromAlfa.save(new Category("cat-hija", "Hija alfa nueva"));
    await fromAlfa.remove("cat-hija");

    expect(await fromAlfa.findById("cat-hija")).toBeNull();
    expect((await fromBeta.findById("cat-hija"))?.name).toBe("Hija beta");
  });

  it("los artículos con el mismo id y sku no se ven ni comparten revisión", async () => {
    for (const [catalog, label] of [
      [alfa, "alfa"],
      [beta, "beta"],
    ] as const) {
      await catalog.attributes().save(new Attribute("a-marca", "Marca"));
      await catalog.categories().save(new Category("cat-1", `Ropa ${label}`, ["a-marca"]));
      await articleCommandsOf(catalog).create({
        id: "p-1",
        name: `Remera ${label}`,
        categoryId: "cat-1",
        values: [{ attribute: "Marca", value: label }],
        variants: [{ id: "v-1", name: "Única", sku: "SKU-1" }],
      });
    }

    const fromAlfa = alfa.articles();
    const fromBeta = beta.articles();

    await alfa.categories().save(new Category("cat-solo-alfa", "Solo alfa", []));

    expect((await fromAlfa.findById("p-1"))?.name).toBe("Remera alfa");
    expect((await fromBeta.findById("p-1"))?.name).toBe("Remera beta");
    expect((await fromAlfa.findByIds(["p-1", "p-ajena"])).map((each) => each.id)).toEqual(["p-1"]);
    expect((await fromAlfa.findByVariantSku("SKU-1"))?.name).toBe("Remera alfa");
    expect((await fromBeta.findByVariantSku("SKU-1"))?.name).toBe("Remera beta");
    expect((await fromAlfa.stateOf("p-1"))?.revision).toBe(1);
    expect((await fromBeta.stateOf("p-1"))?.revision).toBe(1);

    const searched = await fromBeta.search({ text: "alfa", offset: 0, limit: 10 });
    expect(searched.items).toEqual([]);
    expect(searched.total).toBe(0);

    const alfaCommands = articleCommandsOf(alfa);
    const betaCommands = articleCommandsOf(beta);

    await alfaCommands.update("p-1", { name: "Remera alfa nueva" }, { expectedRevision: 1 });

    expect((await fromAlfa.stateOf("p-1"))?.revision).toBe(2);
    expect((await fromBeta.stateOf("p-1"))?.revision).toBe(1);
    expect((await fromBeta.findById("p-1"))?.name).toBe("Remera beta");

    await betaCommands.update("p-1", { name: "Remera beta nueva" }, { expectedRevision: 1 });
    const stale = await rejectionOf(
      betaCommands.update("p-1", { name: "Otra" }, { expectedRevision: 1 }),
    );
    expect(stale).toBeInstanceOf(ArticleStaleError);
    expect((await fromAlfa.findById("p-1"))?.name).toBe("Remera alfa nueva");

    // Categoría ajena: por casos de uso es CATEGORY_NOT_FOUND; por el adaptador, la FK.
    const cross = betaCommands.create({
      id: "p-cruzado",
      name: "Cruzado",
      categoryId: "cat-solo-alfa",
    });
    expect(await codeOf(cross)).toBe("CATEGORY_NOT_FOUND");

    const foreignCategory = new Category("cat-solo-alfa", "Solo alfa", []);
    const constraint = await rejectionOf(
      fromBeta.insert(simpleArticle("p-cruzado", "SKU-CRUZADO", foreignCategory)),
    );
    expect(constraint).toBeInstanceOf(PostgresConstraintError);
    expect(causeCodeOf(constraint)).toBe("23503");

    await alfaCommands.remove("p-1");

    expect(await fromAlfa.findById("p-1")).toBeNull();
    expect((await fromBeta.findById("p-1"))?.name).toBe("Remera beta nueva");
  });

  it("las compatibilidades con la misma firma no se ven entre sí", async () => {
    const fromAlfa = alfa.compatibilities();
    const fromBeta = beta.compatibilities();

    await fromAlfa.insert(statementOf("c-1", "include", [marca, modelo]));
    await fromBeta.insert(statementOf("c-1", "exclude", [marca]));

    expect((await fromAlfa.findById("c-1"))?.effect).toBe("include");
    expect((await fromBeta.findById("c-1"))?.target).toEqual([marca]);
    expect((await fromAlfa.findByArticleId("p-1")).map((each) => each.effect)).toEqual(["include"]);
    expect(await fromAlfa.findMatching([marca])).toEqual([]);
    expect((await fromBeta.findMatching([marca])).map((each) => each.effect)).toEqual(["exclude"]);
    expect((await fromAlfa.findMatching([marca, modelo])).map((each) => each.id)).toEqual(["c-1"]);

    // La firma es única por compañía: el mismo enunciado de alfa entra en beta.
    const repeated = statementOf("c-dup", "include", [modelo, marca]);
    expect(await codeOf(fromAlfa.insert(repeated))).toBe("COMPATIBILITY_ALREADY_EXISTS");
    await fromBeta.insert(statementOf("c-dup", "include", [modelo, marca]));

    await fromAlfa.removeByArticleId("p-1");

    expect(await fromAlfa.findByArticleId("p-1")).toEqual([]);
    expect((await fromBeta.findByArticleId("p-1")).map((each) => each.id)).toEqual([
      "c-1",
      "c-dup",
    ]);

    await fromBeta.remove("c-1");

    expect(await fromBeta.findById("c-1")).toBeNull();
    expect(await fromBeta.findById("c-dup")).not.toBeNull();
  });

  it("los servicios con el mismo id y variante no comparten hijos ni revisión", async () => {
    for (const [catalog, label] of [
      [alfa, "alfa"],
      [beta, "beta"],
    ] as const) {
      await catalog.attributes().save(new Attribute("a-marca", "Marca"));
      await catalog.attributes().save(new Attribute("a-modelo", "Modelo"));
      const own = new Category("cat-1", `Categoría ${label}`);
      await catalog.categories().save(own);
      await catalog.categories().save(new Category("cat-2", `Repuestos ${label}`));
      await catalog.articles().insert(simpleArticle("p-1", "SKU-1", own));
      await catalog.articles().insert(simpleArticle("p-2", "SKU-2", own));
    }

    const fromAlfa = alfa.services();
    const fromBeta = beta.services();
    const alfaCommands = serviceCommandsOf(alfa);
    const betaCommands = serviceCommandsOf(beta);

    await alfa.categories().save(new Category("cat-solo-alfa", "Solo alfa", []));
    await alfa
      .articles()
      .insert(simpleArticle("p-solo-alfa", "SKU-SOLO", new Category("cat-1", "Categoría alfa")));

    await alfaCommands.create({
      id: "s-1",
      name: "Cambio alfa",
      categoryId: "cat-1",
      variants: [{ id: "sv-1", name: "Única", target: [marca] }],
      spareCategoryIds: ["cat-1"],
      sparePartIds: ["p-1"],
    });
    await betaCommands.create({
      id: "s-1",
      name: "Cambio beta",
      categoryId: "cat-1",
      variants: [{ id: "sv-1", name: "Única", target: [modelo] }],
      spareCategoryIds: ["cat-2"],
      sparePartIds: ["p-2"],
    });

    const serviceAlfa = await fromAlfa.findById("s-1");
    const serviceBeta = await fromBeta.findById("s-1");

    expect(serviceAlfa?.name).toBe("Cambio alfa");
    expect(serviceBeta?.name).toBe("Cambio beta");
    expect(serviceAlfa?.spareCategoryIds).toEqual(["cat-1"]);
    expect(serviceBeta?.spareCategoryIds).toEqual(["cat-2"]);
    expect(serviceAlfa?.sparePartIds).toEqual(["p-1"]);
    expect(serviceBeta?.sparePartIds).toEqual(["p-2"]);
    expect(serviceAlfa?.variants[0]?.target).toEqual([marca]);
    expect(serviceBeta?.variants[0]?.target).toEqual([modelo]);
    expect((await fromAlfa.findAll()).map((each) => each.id)).toEqual(["s-1"]);
    expect((await fromBeta.search({ text: "cambio", limit: 10 })).total).toBe(1);

    const alfaQueries = new ServiceQueries(fromAlfa, alfa.categories());
    const betaQueries = new ServiceQueries(fromBeta, beta.categories());

    expect((await alfaQueries.resolveFor("s-1", [marca])).variant?.id).toBe("sv-1");
    expect((await betaQueries.resolveFor("s-1", [marca])).variant).toBeNull();
    expect((await betaQueries.resolveFor("s-1", [modelo])).variant?.id).toBe("sv-1");
    expect((await alfaQueries.offeredTo("cat-1")).items.map((s) => s.name)).toEqual([
      "Cambio alfa",
    ]);
    expect((await betaQueries.offeredTo("cat-1")).items.map((s) => s.name)).toEqual([
      "Cambio beta",
    ]);

    await alfaCommands.update("s-1", { name: "Cambio alfa nuevo" }, { expectedRevision: 1 });

    expect((await fromAlfa.stateOf("s-1"))?.revision).toBe(2);
    expect((await fromBeta.stateOf("s-1"))?.revision).toBe(1);
    expect((await fromBeta.findById("s-1"))?.name).toBe("Cambio beta");

    await betaCommands.update("s-1", { name: "Cambio beta nuevo" }, { expectedRevision: 1 });
    const stale = await rejectionOf(
      betaCommands.update("s-1", { name: "Otra" }, { expectedRevision: 1 }),
    );
    expect(stale).toBeInstanceOf(ServiceStaleError);
    expect((await fromAlfa.findById("s-1"))?.name).toBe("Cambio alfa nuevo");

    // Categoría y repuestos ajenos: los casos de uso no los ven; el adaptador los rechaza.
    const cross = betaCommands.create({
      id: "s-cruzado",
      name: "Cruzado",
      categoryId: "cat-solo-alfa",
    });
    expect(await codeOf(cross)).toBe("CATEGORY_NOT_FOUND");
    const spareCategory = await rejectionOf(
      betaCommands.create({
        id: "s-cruzado-2",
        name: "Cruzado",
        spareCategoryIds: ["cat-solo-alfa"],
      }),
    );
    expect(spareCategory).toBeInstanceOf(CategoryNotFoundError);
    const sparePart = await rejectionOf(
      betaCommands.create({ id: "s-cruzado-3", name: "Cruzado", sparePartIds: ["p-solo-alfa"] }),
    );
    expect(sparePart).toBeInstanceOf(ArticleNotFoundError);

    const constraint = await rejectionOf(
      fromBeta.insert(bareService("s-cruzado-4", "cat-solo-alfa")),
    );
    expect(constraint).toBeInstanceOf(PostgresConstraintError);
    expect(causeCodeOf(constraint)).toBe("23503");

    await alfaCommands.remove("s-1");

    expect(await fromAlfa.findById("s-1")).toBeNull();
    expect((await fromBeta.findById("s-1"))?.name).toBe("Cambio beta nuevo");
  });
});
