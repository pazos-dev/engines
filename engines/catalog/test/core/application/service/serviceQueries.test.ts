import { describe, expect, it } from "vitest";

import { CategoryNotFoundError } from "../../../../src/core/application/category/categoryErrors.js";
import ServiceQueries from "../../../../src/core/application/service/serviceQueries.js";
import { ServiceNotFoundError } from "../../../../src/core/application/service/serviceErrors.js";
import { InvalidCursorError } from "../../../../src/core/application/shared/invalidCursorError.js";
import { InvalidPageError } from "../../../../src/core/application/shared/invalidPageError.js";
import Category from "../../../../src/core/domain/category/category.js";
import type {
  CategoryFilter,
  CategoryPage,
} from "../../../../src/core/domain/category/categoryQuery.js";
import type CategoryRepository from "../../../../src/core/domain/category/categoryRepository.js";
import Service from "../../../../src/core/domain/service/service.js";
import {
  InvalidServiceError,
  ServiceVariantAmbiguousError,
} from "../../../../src/core/domain/service/serviceErrors.js";
import type {
  ServiceFilter,
  ServicePage,
} from "../../../../src/core/application/service/serviceQuery.js";
import type ServiceRepository from "../../../../src/core/application/service/serviceRepository.js";
import ServiceVariant, {
  type ServiceTargetValue,
} from "../../../../src/core/domain/service/serviceVariant.js";
import InMemoryCategoryRepository from "../../../../src/infrastructure/inMemoryCategoryRepository.js";
import InMemoryServiceRepository from "../../../../src/infrastructure/inMemoryServiceRepository.js";

/** Los adaptadores reales y las consultas sobre ellos. */
interface Scenario {
  services: InMemoryServiceRepository;
  categories: InMemoryCategoryRepository;
  queries: ServiceQueries;
}

/** Un servicio de la búsqueda: sólo importan id, nombre y categoría. */
const serviceOf = (
  id: string,
  name: string,
  categoryId: string | null = null,
  options: {
    readonly estimatedTimeMin?: number;
    readonly variants?: readonly ServiceVariant[];
  } = {},
): Service =>
  new Service({
    id,
    name,
    ...(categoryId === null ? {} : { categoryId }),
    ...(options.estimatedTimeMin === undefined
      ? {}
      : { estimatedTimeMin: options.estimatedTimeMin }),
    variants: options.variants ?? [],
  });

/** Una variante con su objetivo y su tiempo opcional. */
const variantOf = (
  id: string,
  name: string,
  target: readonly ServiceTargetValue[],
  estimatedTimeMin?: number | null,
): ServiceVariant =>
  new ServiceVariant({
    id,
    name,
    target,
    ...(estimatedTimeMin === undefined ? {} : { estimatedTimeMin }),
  });

/** Un par del objetivo o del equipo. */
const pair = (attributeId: string, value: string): ServiceTargetValue => ({
  attributeId,
  value,
});

/** Guarda servicios y categorías dados en adaptadores reales. */
const scenarioWith = async (
  services: readonly Service[],
  categories: readonly Category[] = [],
): Promise<Scenario> => {
  const serviceRepository = new InMemoryServiceRepository("catalogo-test");
  const categoryRepository = new InMemoryCategoryRepository("catalogo-test");

  for (const category of categories) {
    await categoryRepository.save(category);
  }

  for (const service of services) {
    await serviceRepository.insert(service);
  }

  return {
    services: serviceRepository,
    categories: categoryRepository,
    queries: new ServiceQueries(serviceRepository, categoryRepository),
  };
};

/** La jerarquía de categorías que usan los casos de `offeredTo`. */
const hierarchy = async (): Promise<readonly Category[]> => {
  const rows = [
    new Category("cat-disp", "Dispositivos", []),
    new Category("cat-pant", "Pantallas", [], { parentId: "cat-disp" }),
    new Category("cat-tact", "Pantallas táctiles", [], { parentId: "cat-pant" }),
    new Category("cat-micro", "Micrófonos", [], { parentId: "cat-tact" }),
    new Category("cat-cam", "Cámaras", [], { parentId: "cat-pant" }),
    new Category("cat-auri", "Auriculares", [], { parentId: "cat-disp" }),
    new Category("cat-otros", "Otros", []),
  ];

  return rows;
};

/** Los servicios de la jerarquía: uno por rama, uno global y dos descendientes. */
const hierarchyServices = (): readonly Service[] => [
  serviceOf("srv-disp", "Servicio 1", "cat-disp"),
  serviceOf("srv-pant", "Servicio 2", "cat-pant"),
  serviceOf("srv-tact", "Servicio 3", "cat-tact"),
  serviceOf("srv-micro", "Servicio 4", "cat-micro"),
  serviceOf("srv-cam", "Servicio 5", "cat-cam"),
  serviceOf("srv-auri", "Servicio 6", "cat-auri"),
  serviceOf("srv-otros", "Servicio 7", "cat-otros"),
  serviceOf("srv-global", "Servicio 8"),
];

/** Captura el rechazo: hay reglas que exigen distinguir un código de otro. */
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

/** Delega en el adaptador real de servicios y cuenta las lecturas. */
class CountingServiceRepository implements ServiceRepository {
  private readonly _inner: InMemoryServiceRepository;
  private _findByIdCalls = 0;
  private _findAllCalls = 0;
  private _searchCalls = 0;

  constructor(inner: InMemoryServiceRepository) {
    this._inner = inner;
  }

  get findByIdCalls(): number {
    return this._findByIdCalls;
  }

  get findAllCalls(): number {
    return this._findAllCalls;
  }

  get searchCalls(): number {
    return this._searchCalls;
  }

  async findById(id: string): Promise<Service | null> {
    this._findByIdCalls += 1;
    return this._inner.findById(id);
  }

  async findAll(): Promise<readonly Service[]> {
    this._findAllCalls += 1;
    return this._inner.findAll();
  }

  async stateOf(id: string): Promise<{ service: Service; revision: number } | null> {
    return this._inner.stateOf(id);
  }

  async insert(service: Service): Promise<void> {
    await this._inner.insert(service);
  }

  async update(service: Service, expectedRevision: number): Promise<void> {
    await this._inner.update(service, expectedRevision);
  }

  async remove(id: string): Promise<void> {
    await this._inner.remove(id);
  }

  async search(filter: ServiceFilter): Promise<ServicePage> {
    this._searchCalls += 1;
    return this._inner.search(filter);
  }
}

/** Delega en el adaptador real de categorías y cuenta las lecturas. */
class CountingCategoryRepository implements CategoryRepository {
  private readonly _inner: InMemoryCategoryRepository;
  private _findByIdCalls = 0;
  private _findAllCalls = 0;

  constructor(inner: InMemoryCategoryRepository) {
    this._inner = inner;
  }

  get findByIdCalls(): number {
    return this._findByIdCalls;
  }

  get findAllCalls(): number {
    return this._findAllCalls;
  }

  async findById(id: string): Promise<Category | null> {
    this._findByIdCalls += 1;
    return this._inner.findById(id);
  }

  async findAll(): Promise<readonly Category[]> {
    this._findAllCalls += 1;
    return this._inner.findAll();
  }

  async save(category: Category): Promise<void> {
    await this._inner.save(category);
  }

  async remove(id: string): Promise<void> {
    await this._inner.remove(id);
  }

  async search(filter: CategoryFilter): Promise<CategoryPage> {
    return this._inner.search(filter);
  }

  async findSubtree(categoryId: string): Promise<readonly Category[]> {
    return this._inner.findSubtree(categoryId);
  }
}

/** Los adaptadores reales envueltos por contadores para ver las lecturas. */
interface CountingScenario {
  services: CountingServiceRepository;
  categories: CountingCategoryRepository;
  queries: ServiceQueries;
}

const countingScenarioWith = async (
  services: readonly Service[],
  categories: readonly Category[] = [],
): Promise<CountingScenario> => {
  const inner = await scenarioWith(services, categories);
  const countedServices = new CountingServiceRepository(inner.services);
  const countedCategories = new CountingCategoryRepository(inner.categories);

  return {
    services: countedServices,
    categories: countedCategories,
    queries: new ServiceQueries(countedServices, countedCategories),
  };
};

/** 21 servicios numerados: alcanzan para ver el límite por defecto de 20. */
const manyServices = (count: number): readonly Service[] =>
  Array.from({ length: count }, (_, index) => {
    const number = String(index + 1).padStart(2, "0");

    return serviceOf(`srv-${number}`, `Servicio ${number}`);
  });

const idsOf = (page: ServicePage): readonly string[] => page.items.map((service) => service.id);

describe("ServiceQueries.search", () => {
  it("sin texto devuelve todos ordenados por nombre plegado y id", async () => {
    const { queries } = await scenarioWith([
      serviceOf("srv-b", "ÁRBOL"),
      serviceOf("srv-a", "arbol"),
      serviceOf("srv-c", "Banana"),
      serviceOf("srv-d", "Zeta"),
    ]);

    const page = await queries.search({});

    expect(idsOf(page)).toEqual(["srv-a", "srv-b", "srv-c", "srv-d"]);
    expect(page.total).toBe(4);
    expect(page.nextCursor).toBeNull();
  });

  it("con texto filtra por nombre plegado como substring", async () => {
    const { queries } = await scenarioWith([
      serviceOf("srv-1", "Cambio de Pantalla"),
      serviceOf("srv-2", "Reparación de placa base"),
      serviceOf("srv-3", "Desbloqueo remoto"),
    ]);

    const uppercase = await queries.search({ text: "PANTALLA" });
    const unaccented = await queries.search({ text: "reparacion" });

    expect(idsOf(uppercase)).toEqual(["srv-1"]);
    expect(uppercase.total).toBe(1);
    expect(idsOf(unaccented)).toEqual(["srv-2"]);
    expect(unaccented.total).toBe(1);
  });

  it("encadena páginas con el cursor sin repetir ni saltear y termina en null", async () => {
    const { queries } = await scenarioWith([
      serviceOf("srv-1", "Servicio 1"),
      serviceOf("srv-2", "Servicio 2"),
      serviceOf("srv-3", "Servicio 3"),
      serviceOf("srv-4", "Servicio 4"),
      serviceOf("srv-5", "Servicio 5"),
    ]);

    const first = await queries.search({ limit: 2 });
    expect(idsOf(first)).toEqual(["srv-1", "srv-2"]);
    expect(first.total).toBe(5);
    expect(first.nextCursor).not.toBeNull();

    const second = await queries.search({ limit: 2, cursor: first.nextCursor ?? "" });
    expect(idsOf(second)).toEqual(["srv-3", "srv-4"]);
    expect(second.total).toBe(5);
    expect(second.nextCursor).not.toBeNull();

    const third = await queries.search({ limit: 2, cursor: second.nextCursor ?? "" });
    expect(idsOf(third)).toEqual(["srv-5"]);
    expect(third.total).toBe(5);
    expect(third.nextCursor).toBeNull();

    expect([...idsOf(first), ...idsOf(second), ...idsOf(third)]).toEqual([
      "srv-1",
      "srv-2",
      "srv-3",
      "srv-4",
      "srv-5",
    ]);
  });

  it("usa límite 20 por defecto y emite cursor con 21 servicios", async () => {
    const { queries } = await scenarioWith(manyServices(21));

    const first = await queries.search({});

    expect(first.items).toHaveLength(20);
    expect(first.total).toBe(21);
    expect(first.nextCursor).not.toBeNull();

    const second = await queries.search({ cursor: first.nextCursor ?? "" });

    expect(second.items.map((service) => service.id)).toEqual(["srv-21"]);
    expect(second.total).toBe(21);
    expect(second.nextCursor).toBeNull();
  });

  it("rechaza un límite 0 o 101 como página inválida antes de leer el puerto", async () => {
    const counting = await countingScenarioWith(manyServices(3));

    const zero = await rejectionOf(() => counting.queries.search({ limit: 0 }));
    const overflow = await rejectionOf(() => counting.queries.search({ limit: 101 }));

    expect(zero).toBeInstanceOf(InvalidPageError);
    expect(zero).toMatchObject({ code: "PAGE_INVALID" });
    expect(zero.message).toContain("0");
    expect(overflow).toBeInstanceOf(InvalidPageError);
    expect(overflow).toMatchObject({ code: "PAGE_INVALID" });
    expect(overflow.message).toContain("101");
    expect(counting.services.searchCalls).toBe(0);
  });

  it("rechaza un cursor indescifrable antes de leer el puerto", async () => {
    const counting = await countingScenarioWith(manyServices(3));

    const rejection = await rejectionOf(() =>
      counting.queries.search({ cursor: "no-es-un-cursor" }),
    );

    expect(rejection).toBeInstanceOf(InvalidCursorError);
    expect(rejection).toMatchObject({ code: "CURSOR_INVALID" });
    expect(rejection.message).toContain("no-es-un-cursor");
    expect(counting.services.searchCalls).toBe(0);
  });
});

describe("ServiceQueries.offeredTo", () => {
  it("incluye la categoría consultada, sus ancestros y los globales; excluye hermanas, descendientes y otra rama", async () => {
    const { queries } = await scenarioWith(hierarchyServices(), await hierarchy());

    const page = await queries.offeredTo("cat-tact");

    expect(idsOf(page)).toEqual(["srv-disp", "srv-pant", "srv-tact", "srv-global"]);
    expect(page.total).toBe(4);
    expect(page.nextCursor).toBeNull();
  });

  it("no incluye los servicios de categorías descendientes", async () => {
    const { queries } = await scenarioWith(hierarchyServices(), await hierarchy());

    const page = await queries.offeredTo("cat-pant");

    expect(idsOf(page)).toEqual(["srv-disp", "srv-pant", "srv-global"]);
    expect(page.total).toBe(3);
  });

  it("pagina por cursor respetando el límite y devuelve el total del filtro completo", async () => {
    const { queries } = await scenarioWith(hierarchyServices(), await hierarchy());

    const first = await queries.offeredTo("cat-tact", { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(idsOf(first)).toEqual(["srv-disp", "srv-pant"]);
    expect(first.total).toBe(4);
    expect(first.nextCursor).not.toBeNull();

    const second = await queries.offeredTo("cat-tact", {
      limit: 2,
      cursor: first.nextCursor ?? "",
    });
    expect(idsOf(second)).toEqual(["srv-tact", "srv-global"]);
    expect(second.total).toBe(4);
    expect(second.nextCursor).toBeNull();
  });

  it("rechaza una categoría inexistente sin leer el puerto de servicios", async () => {
    const counting = await countingScenarioWith(hierarchyServices(), await hierarchy());

    const rejection = await rejectionOf(() => counting.queries.offeredTo("cat-fantasma"));

    expect(rejection).toBeInstanceOf(CategoryNotFoundError);
    expect(rejection).toMatchObject({ code: "CATEGORY_NOT_FOUND" });
    expect(counting.categories.findAllCalls).toBe(1);
    expect(counting.services.searchCalls).toBe(0);
  });

  it("lee las categorías una sola vez y el repositorio de servicios una sola vez por consulta", async () => {
    const counting = await countingScenarioWith(hierarchyServices(), await hierarchy());

    const page = await counting.queries.offeredTo("cat-tact");

    expect(page.total).toBe(4);
    expect(counting.categories.findAllCalls).toBe(1);
    expect(counting.categories.findByIdCalls).toBe(0);
    expect(counting.services.searchCalls).toBe(1);
    expect(counting.services.findByIdCalls).toBe(0);
  });

  it("rechaza límite y cursor inválidos antes de leer ningún puerto", async () => {
    const counting = await countingScenarioWith(hierarchyServices(), await hierarchy());

    const badLimit = await rejectionOf(() => counting.queries.offeredTo("cat-tact", { limit: 0 }));
    const badCursor = await rejectionOf(() =>
      counting.queries.offeredTo("cat-tact", { cursor: "roto" }),
    );

    expect(badLimit).toBeInstanceOf(InvalidPageError);
    expect(badLimit).toMatchObject({ code: "PAGE_INVALID" });
    expect(badCursor).toBeInstanceOf(InvalidCursorError);
    expect(badCursor).toMatchObject({ code: "CURSOR_INVALID" });
    expect(counting.categories.findAllCalls).toBe(0);
    expect(counting.services.searchCalls).toBe(0);
  });
});

describe("ServiceQueries.resolveFor", () => {
  it("rechaza un servicio inexistente con SERVICE_NOT_FOUND", async () => {
    const { queries } = await scenarioWith([]);

    const rejection = await rejectionOf(() => queries.resolveFor("srv-9", []));

    expect(rejection).toBeInstanceOf(ServiceNotFoundError);
    expect(rejection).toMatchObject({ code: "SERVICE_NOT_FOUND" });
    expect(rejection.message).toBe("No existe el servicio srv-9");
  });

  it("sin variantes devuelve variante null y el tiempo del servicio o null si no declara", async () => {
    const { queries } = await scenarioWith([
      serviceOf("srv-con-tiempo", "Con tiempo", null, { estimatedTimeMin: 30 }),
      serviceOf("srv-sin-tiempo", "Sin tiempo"),
    ]);

    const withTime = await queries.resolveFor("srv-con-tiempo", []);
    const withoutTime = await queries.resolveFor("srv-sin-tiempo", []);

    expect(withTime.service.id).toBe("srv-con-tiempo");
    expect(withTime.variant).toBeNull();
    expect(withTime.estimatedTimeMin).toBe(30);
    expect(withoutTime.variant).toBeNull();
    expect(withoutTime.estimatedTimeMin).toBeNull();
  });

  it("elige la variante más específica entre Marca y Marca+Modelo", async () => {
    const { queries } = await scenarioWith([
      serviceOf("srv-pant", "Cambio de pantalla", "cat-pant", {
        estimatedTimeMin: 20,
        variants: [
          variantOf("var-marca", "Pantalla Samsung", [pair("at-marca", "Samsung")], 45),
          variantOf(
            "var-modelo",
            "Pantalla Samsung A02",
            [pair("at-marca", "Samsung"), pair("at-modelo", "A02")],
            60,
          ),
        ],
      }),
    ]);

    const full = await queries.resolveFor("srv-pant", [
      pair("at-marca", "Samsung"),
      pair("at-modelo", "A02"),
    ]);
    const brandOnly = await queries.resolveFor("srv-pant", [pair("at-marca", "Samsung")]);
    const uncovered = await queries.resolveFor("srv-pant", [pair("at-marca", "Apple")]);

    expect(full.variant?.id).toBe("var-modelo");
    expect(full.estimatedTimeMin).toBe(60);
    expect(brandOnly.variant?.id).toBe("var-marca");
    expect(brandOnly.estimatedTimeMin).toBe(45);
    expect(uncovered.variant).toBeNull();
    expect(uncovered.estimatedTimeMin).toBe(20);
  });

  it("falla con SERVICE_VARIANT_AMBIGUOUS cuando dos variantes empatan en la máxima especificidad", async () => {
    const { queries } = await scenarioWith([
      serviceOf("srv-amb", "Cambio de pantalla", null, {
        variants: [
          variantOf(
            "var-1",
            "Por modelo",
            [pair("at-marca", "Samsung"), pair("at-modelo", "A02")],
            30,
          ),
          variantOf(
            "var-2",
            "Por color",
            [pair("at-marca", "Samsung"), pair("at-color", "Negro")],
            40,
          ),
        ],
      }),
    ]);

    const rejection = await rejectionOf(() =>
      queries.resolveFor("srv-amb", [
        pair("at-marca", "Samsung"),
        pair("at-modelo", "A02"),
        pair("at-color", "Negro"),
      ]),
    );

    expect(rejection).toBeInstanceOf(ServiceVariantAmbiguousError);
    expect(rejection).toMatchObject({ code: "SERVICE_VARIANT_AMBIGUOUS" });
  });

  it("hereda el tiempo del servicio cuando la variante no declara y devuelve null si ninguno declara", async () => {
    const { queries } = await scenarioWith([
      serviceOf("srv-hereda", "Cambio de pantalla", null, {
        estimatedTimeMin: 30,
        variants: [
          variantOf("var-propio", "Samsung", [pair("at-marca", "Samsung")], 45),
          variantOf("var-hereda", "Apple", [pair("at-marca", "Apple")], null),
        ],
      }),
      serviceOf("srv-sin-tiempo", "Desbloqueo", null, {
        variants: [variantOf("var-sin-tiempo", "Samsung", [pair("at-marca", "Samsung")], null)],
      }),
    ]);

    const ownTime = await queries.resolveFor("srv-hereda", [pair("at-marca", "Samsung")]);
    const inherited = await queries.resolveFor("srv-hereda", [pair("at-marca", "Apple")]);
    const none = await queries.resolveFor("srv-sin-tiempo", [pair("at-marca", "Samsung")]);

    expect(ownTime.variant?.id).toBe("var-propio");
    expect(ownTime.estimatedTimeMin).toBe(45);
    expect(inherited.variant?.id).toBe("var-hereda");
    expect(inherited.estimatedTimeMin).toBe(30);
    expect(none.variant?.id).toBe("var-sin-tiempo");
    expect(none.estimatedTimeMin).toBeNull();
  });

  it("rechaza valores de equipo inválidos con SERVICE_INVALID", async () => {
    const { queries } = await scenarioWith([
      serviceOf("srv-1", "Cambio de pantalla", null, {
        variants: [variantOf("var-1", "Samsung", [pair("at-marca", "Samsung")])],
      }),
    ]);

    const rejection = await rejectionOf(() =>
      queries.resolveFor("srv-1", [pair("at-marca", "   ")]),
    );

    expect(rejection).toBeInstanceOf(InvalidServiceError);
    expect(rejection).toMatchObject({ code: "SERVICE_INVALID" });
  });
});
