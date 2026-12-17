import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import ServiceQueries, {
  type ServiceResolution,
} from "../../src/core/application/service/serviceQueries.js";
import Category from "../../src/core/domain/category/category.js";
import Service from "../../src/core/domain/service/service.js";
import {
  decodeServiceCursor,
  type ServiceCursor,
} from "../../src/core/application/service/serviceCursor.js";
import type {
  ServiceFilter,
  ServicePage,
} from "../../src/core/application/service/serviceQuery.js";
import type ServiceRepository from "../../src/core/application/service/serviceRepository.js";
import ServiceVariant, {
  type ServiceTargetValue,
} from "../../src/core/domain/service/serviceVariant.js";
import InMemoryCategoryRepository from "../../src/infrastructure/inMemoryCategoryRepository.js";
import InMemoryServiceRepository from "../../src/infrastructure/inMemoryServiceRepository.js";
import { openHarness, type PostgresHarness } from "./postgresHarness.js";

/** La jerarquía de categorías: rama de pantallas, rama de micrófonos y otra rama. */
const categories = (): readonly Category[] => [
  new Category("cat-disp", "Dispositivos", []),
  new Category("cat-pant", "Pantallas", [], { parentId: "cat-disp" }),
  new Category("cat-tact", "Pantallas táctiles", [], { parentId: "cat-pant" }),
  new Category("cat-micro", "Micrófonos", [], { parentId: "cat-tact" }),
  new Category("cat-cam", "Cámaras", [], { parentId: "cat-pant" }),
  new Category("cat-auri", "Auriculares", [], { parentId: "cat-disp" }),
  new Category("cat-otros", "Otros", []),
];

/** Un par del objetivo o del equipo. */
const pair = (attributeId: string, value: string): ServiceTargetValue => ({
  attributeId,
  value,
});

/** Catálogo con nombres plegados repetidos, comodines, globales, variantes y tiempos opcionales. */
const seeds = (): readonly Service[] => [
  new Service({
    id: "srv-1",
    name: "Cambio de Pantalla",
    categoryId: "cat-pant",
    estimatedTimeMin: 60,
    variants: [
      new ServiceVariant({
        id: "var-1a",
        name: "Pantalla Samsung",
        target: [pair("at-marca", "Samsung")],
        estimatedTimeMin: 45,
      }),
      new ServiceVariant({
        id: "var-1b",
        name: "Pantalla Samsung A02",
        target: [pair("at-marca", "Samsung"), pair("at-modelo", "A02")],
        estimatedTimeMin: null,
      }),
    ],
    spareCategoryIds: ["cat-cam"],
    sparePartIds: ["art-1", "art-2"],
  }),
  new Service({
    id: "srv-2",
    name: "CAMBIO DE PANTALLA",
    categoryId: "cat-tact",
    estimatedTimeMin: 50,
  }),
  new Service({ id: "srv-3", name: "Reparación de placa base", categoryId: "cat-disp" }),
  new Service({ id: "srv-4", name: "reparacion de PLACA base", categoryId: "cat-cam" }),
  new Service({ id: "srv-5", name: "Desbloqueo 100% remoto" }),
  new Service({ id: "srv-6", name: "Desbloqueo_remoto" }),
  new Service({ id: "srv-7", name: "Árbol", categoryId: "cat-otros" }),
  new Service({ id: "srv-8", name: "arbol", categoryId: "cat-otros" }),
  new Service({
    id: "srv-9",
    name: "Cambio de batería",
    categoryId: "cat-micro",
    estimatedTimeMin: 25,
  }),
  new Service({ id: "srv-10", name: "Servicio Global", estimatedTimeMin: 30 }),
  new Service({ id: "srv-11", name: 'Pantalla 6.1"', categoryId: "cat-pant" }),
  new Service({ id: "srv-12", name: "Cambio de pantalla", categoryId: "cat-auri" }),
];

/** Los ids de una página, en el orden en que salieron. */
const idsOf = (page: ServicePage): readonly string[] => page.items.map((service) => service.id);

/** Lo que los dos adaptadores tienen que contestar igual. */
const pageSnapshot = (page: ServicePage) => ({
  ids: idsOf(page),
  total: page.total,
  nextCursor: page.nextCursor,
});

/** El agregado completo serializado con sus getters, para comparar los adaptadores. */
const serviceSnapshot = (service: Service | null): string =>
  JSON.stringify(
    service === null
      ? null
      : {
          id: service.id,
          name: service.name,
          categoryId: service.categoryId,
          estimatedTimeMin: service.estimatedTimeMin,
          variants: service.variants.map((variant) => ({
            id: variant.id,
            name: variant.name,
            target: variant.target,
            estimatedTimeMin: variant.estimatedTimeMin,
            specificity: variant.specificity,
            signature: variant.signature,
          })),
          spareCategoryIds: service.spareCategoryIds,
          sparePartIds: service.sparePartIds,
        },
  );

/** Recorre todas las páginas con el cursor hasta que el motor no emite más. */
const pagesOf = async (
  repository: ServiceRepository,
  limit: number,
  filter: Omit<ServiceFilter, "cursor" | "limit"> = {},
): Promise<ServicePage[]> => {
  const pages: ServicePage[] = [];
  let cursor: ServiceCursor | undefined;

  for (let page = 0; page <= 20; page += 1) {
    const result = await repository.search({
      ...filter,
      limit,
      ...(cursor === undefined ? {} : { cursor }),
    });

    pages.push(result);

    if (result.nextCursor === null) {
      return pages;
    }

    const decoded = decodeServiceCursor(result.nextCursor);

    if (decoded === null) {
      throw new Error("el motor emitió un cursor que no se puede decodificar");
    }

    cursor = decoded;
  }

  throw new Error("la paginación no terminó: el cursor no cierra");
};

describe("Contrato de servicios: memoria y PostgreSQL contestan igual (S9)", () => {
  let harness: PostgresHarness;
  let inMemoryServices: InMemoryServiceRepository;
  let inMemoryCategories: InMemoryCategoryRepository;
  let memoryQueries: ServiceQueries;
  let postgresQueries: ServiceQueries;

  beforeAll(async () => {
    harness = await openHarness("paridad_servicios");
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await harness.reset();
    inMemoryServices = new InMemoryServiceRepository("catalogo-test");
    inMemoryCategories = new InMemoryCategoryRepository("catalogo-test");

    for (const category of categories()) {
      await inMemoryCategories.save(category);
      await harness.categories.save(category);
    }

    for (const service of seeds()) {
      await inMemoryServices.insert(service);
      await harness.services.insert(service);
    }

    memoryQueries = new ServiceQueries(inMemoryServices, inMemoryCategories);
    postgresQueries = new ServiceQueries(harness.services, harness.categories);
  });

  /** Corre la misma búsqueda de repositorio en los dos adaptadores y compara todo. */
  const bothSearch = async (filter: ServiceFilter) => {
    const fromMemory = await inMemoryServices.search(filter);
    const fromPostgres = await harness.services.search(filter);

    expect(pageSnapshot(fromPostgres)).toEqual(pageSnapshot(fromMemory));
    expect(fromPostgres.items.map(serviceSnapshot)).toEqual(fromMemory.items.map(serviceSnapshot));

    return { fromMemory, fromPostgres };
  };

  /** Corre la misma consulta de servicios ofrecidos en los dos adaptadores. */
  const bothOfferedTo = async (
    categoryId: string,
    input: { limit?: number; cursor?: string } = {},
  ) => {
    const fromMemory = await memoryQueries.offeredTo(categoryId, input);
    const fromPostgres = await postgresQueries.offeredTo(categoryId, input);

    expect(pageSnapshot(fromPostgres)).toEqual(pageSnapshot(fromMemory));
    expect(fromPostgres.items.map(serviceSnapshot)).toEqual(fromMemory.items.map(serviceSnapshot));

    return { fromMemory, fromPostgres };
  };

  /** Corre la misma resolución de variante en los dos adaptadores. */
  const bothResolution = async (
    serviceId: string,
    values: readonly ServiceTargetValue[],
  ): Promise<{ fromMemory: ServiceResolution; fromPostgres: ServiceResolution }> => {
    const fromMemory = await memoryQueries.resolveFor(serviceId, values);
    const fromPostgres = await postgresQueries.resolveFor(serviceId, values);

    expect(serviceSnapshot(fromPostgres.service)).toBe(serviceSnapshot(fromMemory.service));
    expect(fromPostgres.variant === null ? null : fromPostgres.variant.id).toBe(
      fromMemory.variant === null ? null : fromMemory.variant.id,
    );
    expect(fromPostgres.estimatedTimeMin).toBe(fromMemory.estimatedTimeMin);

    return { fromMemory, fromPostgres };
  };

  it("stateOf devuelve la misma revisión y el mismo agregado en memoria y Postgres", async () => {
    for (const seed of seeds()) {
      const fromMemory = await inMemoryServices.stateOf(seed.id);
      const fromPostgres = await harness.services.stateOf(seed.id);

      expect(fromPostgres?.revision).toBe(fromMemory?.revision);
      expect(fromPostgres?.revision).toBe(1);
      expect(serviceSnapshot(fromPostgres?.service ?? null)).toBe(
        serviceSnapshot(fromMemory?.service ?? null),
      );
    }
  });

  it("reconstruye por id y en findAll los mismos agregados que la memoria", async () => {
    for (const seed of seeds()) {
      const fromMemory = await inMemoryServices.findById(seed.id);
      const fromPostgres = await harness.services.findById(seed.id);

      expect(fromPostgres).not.toBeNull();
      expect(serviceSnapshot(fromPostgres)).toBe(serviceSnapshot(fromMemory));
    }

    const fromMemory = await inMemoryServices.findAll();
    const fromPostgres = await harness.services.findAll();

    expect(fromPostgres.map(serviceSnapshot)).toEqual(fromMemory.map(serviceSnapshot));
    expect(fromPostgres.map((service) => service.id)).toEqual(
      fromMemory.map((service) => service.id),
    );
  });

  it("sin filtro ordena por nombre plegado y desempata por id en los dos adaptadores", async () => {
    const { fromPostgres } = await bothSearch({ limit: 50 });

    expect(fromPostgres.nextCursor).toBeNull();
    expect(fromPostgres.total).toBe(seeds().length);
    expect(idsOf(fromPostgres)).toEqual([
      "srv-7",
      "srv-8",
      "srv-9",
      "srv-1",
      "srv-12",
      "srv-2",
      "srv-5",
      "srv-6",
      "srv-11",
      "srv-3",
      "srv-4",
      "srv-10",
    ]);
  });

  it("busca por texto plegado, substring y comodines literales igual en los dos", async () => {
    const upper = await bothSearch({ text: "PANTALLA", limit: 50 });
    const accent = await bothSearch({ text: "reparacion", limit: 50 });
    const substring = await bothSearch({ text: "placa", limit: 50 });
    const percent = await bothSearch({ text: "%", limit: 50 });
    const underscore = await bothSearch({ text: "_", limit: 50 });
    const literalPercent = await bothSearch({ text: "100%", limit: 50 });

    expect(idsOf(upper.fromPostgres)).toEqual(["srv-1", "srv-12", "srv-2", "srv-11"]);
    expect(upper.fromPostgres.total).toBe(4);
    expect(idsOf(accent.fromPostgres)).toEqual(["srv-3", "srv-4"]);
    expect(accent.fromPostgres.total).toBe(2);
    expect(idsOf(substring.fromPostgres)).toEqual(["srv-3", "srv-4"]);
    expect(substring.fromPostgres.total).toBe(2);
    expect(idsOf(percent.fromPostgres)).toEqual(["srv-5"]);
    expect(percent.fromPostgres.total).toBe(1);
    expect(idsOf(underscore.fromPostgres)).toEqual(["srv-6"]);
    expect(underscore.fromPostgres.total).toBe(1);
    expect(idsOf(literalPercent.fromPostgres)).toEqual(["srv-5"]);
    expect(literalPercent.fromPostgres.total).toBe(1);
  });

  it("filtra por categorías y globales igual en los dos adaptadores", async () => {
    const onlyCategory = await bothSearch({ categoryIds: ["cat-pant"], limit: 50 });
    const withGlobal = await bothSearch({
      categoryIds: ["cat-pant"],
      includeGlobal: true,
      limit: 50,
    });
    const emptyWithoutGlobal = await bothSearch({ categoryIds: [], limit: 50 });
    const emptyWithGlobal = await bothSearch({
      categoryIds: [],
      includeGlobal: true,
      limit: 50,
    });
    const combined = await bothSearch({
      text: "pantalla",
      categoryIds: ["cat-pant"],
      includeGlobal: true,
      limit: 50,
    });

    expect(idsOf(onlyCategory.fromPostgres)).toEqual(["srv-1", "srv-11"]);
    expect(onlyCategory.fromPostgres.total).toBe(2);
    expect(idsOf(withGlobal.fromPostgres)).toEqual(["srv-1", "srv-5", "srv-6", "srv-11", "srv-10"]);
    expect(withGlobal.fromPostgres.total).toBe(5);
    expect(emptyWithoutGlobal.fromPostgres.items).toEqual([]);
    expect(emptyWithoutGlobal.fromPostgres.total).toBe(0);
    expect(emptyWithoutGlobal.fromPostgres.nextCursor).toBeNull();
    expect(idsOf(emptyWithGlobal.fromPostgres)).toEqual(["srv-5", "srv-6", "srv-10"]);
    expect(emptyWithGlobal.fromPostgres.total).toBe(3);
    expect(idsOf(combined.fromPostgres)).toEqual(["srv-1", "srv-11"]);
    expect(combined.fromPostgres.total).toBe(2);
  });

  it("pagina con cursor chico hasta el final sin repetir ni saltear", async () => {
    const fromMemory = await pagesOf(inMemoryServices, 3);
    const fromPostgres = await pagesOf(harness.services, 3);

    expect(fromPostgres.map(pageSnapshot)).toEqual(fromMemory.map(pageSnapshot));

    const flattened = fromPostgres.flatMap(idsOf);

    expect(flattened).toEqual([
      "srv-7",
      "srv-8",
      "srv-9",
      "srv-1",
      "srv-12",
      "srv-2",
      "srv-5",
      "srv-6",
      "srv-11",
      "srv-3",
      "srv-4",
      "srv-10",
    ]);
    expect(new Set(flattened).size).toBe(seeds().length);
    expect(fromPostgres.at(-1)?.nextCursor).toBeNull();
    expect(fromPostgres.every((page) => page.total === seeds().length)).toBe(true);
  });

  it("el cursor keyset no repite ni saltea servicios con el mismo nombre plegado", async () => {
    const fromMemory = await pagesOf(inMemoryServices, 2, { text: "pantalla" });
    const fromPostgres = await pagesOf(harness.services, 2, { text: "pantalla" });

    expect(fromPostgres.map(pageSnapshot)).toEqual(fromMemory.map(pageSnapshot));
    expect(fromPostgres.map(idsOf)).toEqual([
      ["srv-1", "srv-12"],
      ["srv-2", "srv-11"],
    ]);
    expect(decodeServiceCursor(fromPostgres[0]?.nextCursor ?? "")).toEqual({
      nameFolded: "cambio de pantalla",
      id: "srv-12",
    });
    expect(fromPostgres.at(-1)?.nextCursor).toBeNull();
  });

  it("una ventana más allá del final deja items vacío con el total intacto", async () => {
    const beyond = await bothSearch({
      limit: 5,
      cursor: { nameFolded: "zzzz", id: "srv-99" },
    });
    const filtered = await bothSearch({
      text: "pantalla",
      limit: 5,
      cursor: { nameFolded: "zzzz", id: "srv-99" },
    });

    expect(beyond.fromPostgres.items).toEqual([]);
    expect(beyond.fromPostgres.total).toBe(seeds().length);
    expect(beyond.fromPostgres.nextCursor).toBeNull();
    expect(filtered.fromPostgres.items).toEqual([]);
    expect(filtered.fromPostgres.total).toBe(4);
    expect(filtered.fromPostgres.nextCursor).toBeNull();
  });

  it("offeredTo incluye la propia, ancestros y globales, y excluye hermanas y descendientes", async () => {
    const { fromPostgres } = await bothOfferedTo("cat-tact");

    const ids = idsOf(fromPostgres);

    expect(ids).toEqual(["srv-1", "srv-2", "srv-5", "srv-6", "srv-11", "srv-3", "srv-10"]);
    expect(fromPostgres.total).toBe(7);
    expect(ids).not.toContain("srv-4");
    expect(ids).not.toContain("srv-9");
    expect(ids).not.toContain("srv-12");
    expect(ids).not.toContain("srv-7");
  });

  it("offeredTo pagina con el mismo cursor en los dos adaptadores", async () => {
    const first = await bothOfferedTo("cat-tact", { limit: 3 });
    const cursor = first.fromPostgres.nextCursor ?? "";

    expect(cursor).not.toBe("");
    expect(first.fromMemory.nextCursor).toBe(cursor);

    const second = await bothOfferedTo("cat-tact", { limit: 3, cursor });

    expect(idsOf(first.fromPostgres)).toEqual(["srv-1", "srv-2", "srv-5"]);
    expect(idsOf(second.fromPostgres)).toEqual(["srv-6", "srv-11", "srv-3"]);
  });

  it("resolveFor elige la misma variante y el mismo tiempo efectivo en los dos", async () => {
    const full = await bothResolution("srv-1", [
      pair("at-marca", "Samsung"),
      pair("at-modelo", "A02"),
    ]);
    const brand = await bothResolution("srv-1", [pair("at-marca", "Samsung")]);
    const uncovered = await bothResolution("srv-1", [pair("at-marca", "Apple")]);
    const withoutTime = await bothResolution("srv-3", []);
    const ownTime = await bothResolution("srv-9", []);

    // La variante más específica gana y hereda el tiempo del servicio cuando no declara.
    expect(full.fromPostgres.variant?.id).toBe("var-1b");
    expect(full.fromPostgres.estimatedTimeMin).toBe(60);
    expect(brand.fromPostgres.variant?.id).toBe("var-1a");
    expect(brand.fromPostgres.estimatedTimeMin).toBe(45);
    expect(uncovered.fromPostgres.variant).toBeNull();
    expect(uncovered.fromPostgres.estimatedTimeMin).toBe(60);
    expect(withoutTime.fromPostgres.variant).toBeNull();
    expect(withoutTime.fromPostgres.estimatedTimeMin).toBeNull();
    expect(ownTime.fromPostgres.variant).toBeNull();
    expect(ownTime.fromPostgres.estimatedTimeMin).toBe(25);
  });
});
