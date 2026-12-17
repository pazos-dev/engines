import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import Category from "../../src/core/domain/category/category.js";
import Service from "../../src/core/domain/service/service.js";
import { encodeServiceCursor } from "../../src/core/application/service/serviceCursor.js";
import ServiceVariant from "../../src/core/domain/service/serviceVariant.js";
import { PostgresConstraintError } from "../../src/postgres/index.js";
import { causeCodeOf, rejectionOf } from "./codeOf.js";
import { openHarness, type PostgresHarness } from "./postgresHarness.js";

const pantallas = new Category("cat-pant", "Pantallas", []);
const carga = new Category("cat-carga", "Carga", []);
const repuestos = new Category("cat-rep", "Repuestos", []);
const otros = new Category("cat-otro", "Otros", []);

/** Un servicio mínimo: sin categoría, tiempo, variantes ni repuestos. */
const minimalService = (): Service => new Service({ id: "srv-min", name: "Desbloqueo remoto" });

/** Un servicio con todas las partes del agregado en orden. */
const fullService = (): Service =>
  new Service({
    id: "srv-full",
    name: "Cambio de pantalla",
    categoryId: "cat-pant",
    estimatedTimeMin: 60,
    variants: [
      new ServiceVariant({
        id: "var-marca",
        name: "Pantalla Samsung",
        target: [{ attributeId: "at-marca", value: "SAMSUNG" }],
        estimatedTimeMin: 45,
      }),
      new ServiceVariant({
        id: "var-modelo",
        name: "Pantalla Samsung A02",
        target: [
          { attributeId: "at-marca", value: "Samsung" },
          { attributeId: "at-modelo", value: "A02" },
        ],
        estimatedTimeMin: null,
      }),
    ],
    spareCategoryIds: ["cat-rep", "cat-otro"],
    sparePartIds: ["art-1", "art-2"],
  });

/** Cuenta las filas de una tabla del catálogo en la base del harness. */
const countOf = async (harness: PostgresHarness, table: string): Promise<number> => {
  const { rows } = await harness.pool.query<{ total: number }>(
    `select count(*)::int as total from ${table}`,
  );

  return rows[0]?.total ?? 0;
};

describe("PostgresServiceRepository", () => {
  let harness: PostgresHarness;

  beforeAll(async () => {
    harness = await openHarness("services");
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await harness.reset();
    await harness.categories.save(pantallas);
    await harness.categories.save(carga);
    await harness.categories.save(repuestos);
    await harness.categories.save(otros);
  });

  it("guarda un servicio mínimo y lo reconstruye con los valores por omisión", async () => {
    await harness.services.save(minimalService());

    const found = await harness.services.findById("srv-min");

    expect(found?.id).toBe("srv-min");
    expect(found?.name).toBe("Desbloqueo remoto");
    expect(found?.categoryId).toBeNull();
    expect(found?.estimatedTimeMin).toBeNull();
    expect(found?.variants).toEqual([]);
    expect(found?.spareCategoryIds).toEqual([]);
    expect(found?.sparePartIds).toEqual([]);
  });

  it("devuelve null cuando no encuentra el servicio", async () => {
    expect(await harness.services.findById("srv-inexistente")).toBeNull();
  });

  it("guarda un servicio completo con variantes, objetivo y repuestos en orden", async () => {
    await harness.services.save(fullService());

    const found = await harness.services.findById("srv-full");

    expect(found?.id).toBe("srv-full");
    expect(found?.name).toBe("Cambio de pantalla");
    expect(found?.categoryId).toBe("cat-pant");
    expect(found?.estimatedTimeMin).toBe(60);
    expect(found?.spareCategoryIds).toEqual(["cat-rep", "cat-otro"]);
    expect(found?.sparePartIds).toEqual(["art-1", "art-2"]);
    expect(found?.variants.map((variant) => variant.id)).toEqual(["var-marca", "var-modelo"]);
    expect(found?.variants.map((variant) => variant.name)).toEqual([
      "Pantalla Samsung",
      "Pantalla Samsung A02",
    ]);
    expect(found?.variants.map((variant) => variant.estimatedTimeMin)).toEqual([45, null]);
    expect(found?.variants[0]?.target).toEqual([{ attributeId: "at-marca", value: "SAMSUNG" }]);
    expect(found?.variants[1]?.target).toEqual([
      { attributeId: "at-marca", value: "Samsung" },
      { attributeId: "at-modelo", value: "A02" },
    ]);
  });

  it("findAll devuelve todos los servicios ordenados por id", async () => {
    await harness.services.save(new Service({ id: "srv-c", name: "Zeta" }));
    await harness.services.save(new Service({ id: "srv-a", name: "Alfa" }));
    await harness.services.save(new Service({ id: "srv-b", name: "Beta" }));

    const all = await harness.services.findAll();

    expect(all.map((service) => service.id)).toEqual(["srv-a", "srv-b", "srv-c"]);
    expect(all.map((service) => service.name)).toEqual(["Alfa", "Beta", "Zeta"]);
  });

  it("volver a guardar el mismo id reemplaza el agregado completo", async () => {
    await harness.services.save(fullService());

    const updated = new Service({
      id: "srv-full",
      name: "Cambio de batería",
      categoryId: null,
      estimatedTimeMin: 90,
      variants: [
        new ServiceVariant({
          id: "var-nueva",
          name: "Batería Samsung",
          target: [{ attributeId: "at-marca", value: "SAMSUNG" }],
          estimatedTimeMin: 30,
        }),
      ],
      spareCategoryIds: ["cat-rep"],
      sparePartIds: [],
    });
    await harness.services.save(updated);

    const found = await harness.services.findById("srv-full");

    expect(found?.name).toBe("Cambio de batería");
    expect(found?.categoryId).toBeNull();
    expect(found?.estimatedTimeMin).toBe(90);
    expect(found?.variants.map((variant) => variant.id)).toEqual(["var-nueva"]);
    expect(found?.variants[0]?.target).toEqual([{ attributeId: "at-marca", value: "SAMSUNG" }]);
    expect(found?.spareCategoryIds).toEqual(["cat-rep"]);
    expect(found?.sparePartIds).toEqual([]);

    // Los hijos viejos y sus objetivos se fueron con el reemplazo: no quedan huérfanos.
    const variants = await harness.pool.query<{ id: string }>("select id from service_variants");

    expect(variants.rows.map((row) => row.id)).toEqual(["var-nueva"]);
    expect(await countOf(harness, "service_variants")).toBe(1);
    expect(await countOf(harness, "service_variant_targets")).toBe(1);
    expect(await countOf(harness, "service_spare_categories")).toBe(1);
    expect(await countOf(harness, "service_spare_parts")).toBe(0);

    const cleared = new Service({
      id: "srv-full",
      name: "Cambio de batería",
      categoryId: null,
      estimatedTimeMin: null,
      variants: [],
      spareCategoryIds: [],
      sparePartIds: [],
    });
    await harness.services.save(cleared);

    const empty = await harness.services.findById("srv-full");

    expect(empty?.estimatedTimeMin).toBeNull();
    expect(empty?.variants).toEqual([]);
    expect(empty?.spareCategoryIds).toEqual([]);
    expect(empty?.sparePartIds).toEqual([]);
    expect(await countOf(harness, "service_variants")).toBe(0);
    expect(await countOf(harness, "service_variant_targets")).toBe(0);
    expect(await countOf(harness, "service_spare_categories")).toBe(0);
    expect(await countOf(harness, "service_spare_parts")).toBe(0);
  });

  it("remove borra el servicio y todas sus filas hijas", async () => {
    await harness.services.save(fullService());

    await harness.services.remove("srv-full");

    expect(await harness.services.findById("srv-full")).toBeNull();
    expect(await countOf(harness, "services")).toBe(0);
    expect(await countOf(harness, "service_variants")).toBe(0);
    expect(await countOf(harness, "service_variant_targets")).toBe(0);
    expect(await countOf(harness, "service_spare_categories")).toBe(0);
    expect(await countOf(harness, "service_spare_parts")).toBe(0);
  });

  it("remove de un id inexistente no falla", async () => {
    await expect(harness.services.remove("srv-inexistente")).resolves.toBeUndefined();
    expect(await harness.services.findById("srv-inexistente")).toBeNull();
  });

  it("rechaza con POSTGRES_CONSTRAINT la categoría inexistente y no guarda nada", async () => {
    const bad = new Service({
      id: "srv-bad",
      name: "Servicio inválido",
      categoryId: "cat-fantasma",
    });

    const error = await rejectionOf(harness.services.save(bad));

    expect(error).toBeInstanceOf(PostgresConstraintError);
    expect((error as { code?: string }).code).toBe("POSTGRES_CONSTRAINT");
    expect(causeCodeOf(error)).toBe("23503");
    expect((error as Error).message).toContain("cat-fantasma");
    expect((error as Error).message).toContain("srv-bad");
    expect(await harness.services.findById("srv-bad")).toBeNull();
    expect(await countOf(harness, "services")).toBe(0);
  });

  it("rechaza con POSTGRES_CONSTRAINT la variante de otro servicio y revierte el alta", async () => {
    await harness.services.save(
      new Service({
        id: "srv-a",
        name: "Servicio A",
        variants: [
          new ServiceVariant({
            id: "var-compartida",
            name: "Variante compartida",
            target: [{ attributeId: "at-marca", value: "Samsung" }],
          }),
        ],
      }),
    );

    const duplicated = new Service({
      id: "srv-b",
      name: "Servicio B",
      variants: [
        new ServiceVariant({
          id: "var-compartida",
          name: "Variante compartida",
          target: [{ attributeId: "at-marca", value: "Samsung" }],
        }),
      ],
    });

    const error = await rejectionOf(harness.services.save(duplicated));

    expect(error).toBeInstanceOf(PostgresConstraintError);
    expect((error as { code?: string }).code).toBe("POSTGRES_CONSTRAINT");
    expect(causeCodeOf(error)).toBe("23505");
    expect((error as Error).message).toContain("service_variants_pkey");
    expect((error as Error).message).toContain("srv-b");
    expect(await harness.services.findById("srv-b")).toBeNull();
    expect(await countOf(harness, "services")).toBe(1);
    expect((await harness.services.findById("srv-a"))?.variants[0]?.id).toBe("var-compartida");
  });

  describe("búsqueda", () => {
    beforeEach(async () => {
      await harness.services.save(
        new Service({ id: "srv-1", name: "Cambio de Pantalla", categoryId: "cat-pant" }),
      );
      await harness.services.save(
        new Service({ id: "srv-2", name: "Cambio de pin de carga", categoryId: "cat-carga" }),
      );
      await harness.services.save(new Service({ id: "srv-3", name: "Desbloqueo remoto" }));
      await harness.services.save(
        new Service({ id: "srv-4", name: "Reparación de placa base", categoryId: "cat-carga" }),
      );
    });

    it("filtra por texto plegado como substring", async () => {
      const upper = await harness.services.search({ text: "PANTALLA", limit: 10 });
      const unaccented = await harness.services.search({ text: "reparacion", limit: 10 });

      expect(upper.items.map((service) => service.id)).toEqual(["srv-1"]);
      expect(upper.total).toBe(1);
      expect(upper.nextCursor).toBeNull();
      expect(unaccented.items.map((service) => service.id)).toEqual(["srv-4"]);
      expect(unaccented.total).toBe(1);
    });

    it("filtra por categorías e incluye globales solo cuando se pide", async () => {
      const onlyCategory = await harness.services.search({
        categoryIds: ["cat-pant"],
        limit: 10,
      });
      const withGlobal = await harness.services.search({
        categoryIds: ["cat-pant"],
        includeGlobal: true,
        limit: 10,
      });
      const noCategory = await harness.services.search({ categoryIds: [], limit: 10 });
      const globalOnly = await harness.services.search({
        categoryIds: [],
        includeGlobal: true,
        limit: 10,
      });

      expect(onlyCategory.items.map((service) => service.id)).toEqual(["srv-1"]);
      expect(onlyCategory.total).toBe(1);
      expect(withGlobal.items.map((service) => service.id)).toEqual(["srv-1", "srv-3"]);
      expect(withGlobal.total).toBe(2);
      expect(noCategory.items).toEqual([]);
      expect(noCategory.total).toBe(0);
      expect(noCategory.nextCursor).toBeNull();
      expect(globalOnly.items.map((service) => service.id)).toEqual(["srv-3"]);
      expect(globalOnly.total).toBe(1);
    });

    it("ordena por nombre plegado y pagina con cursor keyset", async () => {
      const first = await harness.services.search({ limit: 2 });
      const second = await harness.services.search({
        limit: 2,
        cursor: { nameFolded: "cambio de pin de carga", id: "srv-2" },
      });
      const beyond = await harness.services.search({
        limit: 2,
        cursor: { nameFolded: "reparacion de placa base", id: "srv-4" },
      });

      expect(first.items.map((service) => service.id)).toEqual(["srv-1", "srv-2"]);
      expect(first.total).toBe(4);
      expect(first.nextCursor).toBe(
        encodeServiceCursor({ nameFolded: "cambio de pin de carga", id: "srv-2" }),
      );
      expect(second.items.map((service) => service.id)).toEqual(["srv-3", "srv-4"]);
      expect(second.total).toBe(4);
      expect(second.nextCursor).toBeNull();
      expect(beyond.items).toEqual([]);
      expect(beyond.total).toBe(4);
      expect(beyond.nextCursor).toBeNull();
    });

    it("reconstruye el agregado completo de la ventana", async () => {
      await harness.services.save(fullService());

      const page = await harness.services.search({ text: "pantalla", limit: 10 });
      const found = page.items.find((service) => service.id === "srv-full");

      expect(page.total).toBe(2);
      expect(found?.categoryId).toBe("cat-pant");
      expect(found?.variants.map((variant) => variant.id)).toEqual(["var-marca", "var-modelo"]);
      expect(found?.spareCategoryIds).toEqual(["cat-rep", "cat-otro"]);
      expect(found?.sparePartIds).toEqual(["art-1", "art-2"]);
    });
  });
});
