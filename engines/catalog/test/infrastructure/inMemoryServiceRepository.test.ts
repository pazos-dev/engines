import { describe, expect, it } from "vitest";

import {
  decodeServiceCursor,
  encodeServiceCursor,
  type ServiceCursor,
} from "../../src/core/application/service/serviceCursor.js";
import {
  ServiceAlreadyExistsError,
  ServiceNotFoundError,
  ServiceStaleError,
} from "../../src/core/application/service/serviceErrors.js";
import Service from "../../src/core/domain/service/service.js";
import type { ServicePage } from "../../src/core/application/service/serviceQuery.js";
import ServiceVariant from "../../src/core/domain/service/serviceVariant.js";
import InMemoryServiceRepository from "../../src/infrastructure/inMemoryServiceRepository.js";

/** Guarda los servicios dados y devuelve el adaptador real ya cargado. */
const repositoryWith = async (services: readonly Service[]): Promise<InMemoryServiceRepository> => {
  const repository = new InMemoryServiceRepository("catalogo-test");

  for (const service of services) {
    await repository.insert(service);
  }

  return repository;
};

/** Captura el rechazo: hay reglas que exigen distinguir un código de otro. */
const rejectionOf = async (operation: Promise<unknown>): Promise<Error> => {
  try {
    await operation;
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }

    throw error;
  }

  throw new Error("se esperaba un rechazo");
};

/** Los ids de una página, en el orden en que salieron. */
const idsOf = (page: ServicePage): readonly string[] => page.items.map((service) => service.id);

/** Decodifica un cursor emitido por el motor y falla si no se pudo leer. */
const cursorOf = (text: string): ServiceCursor => {
  const cursor = decodeServiceCursor(text);

  if (cursor === null) {
    throw new Error(`se esperaba un cursor decodificable y llegó ${text}`);
  }

  return cursor;
};

describe("InMemoryServiceRepository", () => {
  it("guarda y encuentra un servicio por id en revisión 1", async () => {
    const repository = new InMemoryServiceRepository("catalogo-test");
    const service = new Service({ id: "srv-1", name: "Cambio de pantalla" });

    await repository.insert(service);

    const found = await repository.findById("srv-1");
    expect(found?.name).toBe("Cambio de pantalla");
    expect(found?.categoryId).toBeNull();
    expect(await repository.stateOf("srv-1")).toEqual({ service, revision: 1 });
  });

  it("stateOf devuelve null cuando no lo tiene", async () => {
    expect(await new InMemoryServiceRepository("catalogo-test").stateOf("srv-1")).toBeNull();
  });

  it("rechaza insertar un id repetido sin pisar el servicio guardado", async () => {
    const repository = new InMemoryServiceRepository("catalogo-test");
    const stored = new Service({ id: "srv-1", name: "Cambio de pantalla", categoryId: "cat-1" });
    await repository.insert(stored);

    const rejection = await rejectionOf(
      repository.insert(new Service({ id: "srv-1", name: "Otro", categoryId: "cat-2" })),
    );

    expect(rejection).toBeInstanceOf(ServiceAlreadyExistsError);
    expect(rejection).toMatchObject({ code: "SERVICE_ALREADY_EXISTS" });
    expect(await repository.findById("srv-1")).toBe(stored);
    expect(await repository.stateOf("srv-1")).toEqual({ service: stored, revision: 1 });
    expect(idsOf(await repository.search({ categoryIds: ["cat-1"], limit: 20 }))).toEqual([
      "srv-1",
    ]);
    expect(idsOf(await repository.search({ categoryIds: ["cat-2"], limit: 20 }))).toEqual([]);
  });

  it("devuelve null cuando no lo tiene", async () => {
    expect(await new InMemoryServiceRepository("catalogo-test").findById("srv-1")).toBeNull();
  });

  it("reemplaza el servicio que ya tenía ese id y sube la revisión", async () => {
    const repository = new InMemoryServiceRepository("catalogo-test");
    await repository.insert(new Service({ id: "srv-1", name: "Cambio de pantalla" }));

    const updated = new Service({
      id: "srv-1",
      name: "Cambio de pin de carga",
      categoryId: "cat-carga",
      estimatedTimeMin: 30,
    });
    await repository.update(updated, 1);

    const found = await repository.findById("srv-1");
    expect(found?.name).toBe("Cambio de pin de carga");
    expect(found?.categoryId).toBe("cat-carga");
    expect(found?.estimatedTimeMin).toBe(30);
    expect(await repository.stateOf("srv-1")).toEqual({ service: updated, revision: 2 });
  });

  it("rechaza actualizar un id inexistente con SERVICE_NOT_FOUND", async () => {
    const repository = new InMemoryServiceRepository("catalogo-test");

    const rejection = await rejectionOf(
      repository.update(new Service({ id: "srv-9", name: "Nuevo" }), 1),
    );

    expect(rejection).toBeInstanceOf(ServiceNotFoundError);
    expect(rejection).toMatchObject({ code: "SERVICE_NOT_FOUND" });
  });

  it("rechaza actualizar con revisión vencida sin escribir ni tocar los índices", async () => {
    const repository = await repositoryWith([
      new Service({ id: "srv-1", name: "Cambio", categoryId: "cat-1" }),
    ]);
    const stored = await repository.findById("srv-1");

    const rejection = await rejectionOf(
      repository.update(new Service({ id: "srv-1", name: "Otro", categoryId: "cat-2" }), 2),
    );

    expect(rejection).toBeInstanceOf(ServiceStaleError);
    expect(rejection).toMatchObject({ code: "SERVICE_STALE", expectedRevision: 2 });
    expect(await repository.findById("srv-1")).toBe(stored);
    expect(await repository.stateOf("srv-1")).toEqual({ service: stored, revision: 1 });
    expect(idsOf(await repository.search({ categoryIds: ["cat-1"], limit: 20 }))).toEqual([
      "srv-1",
    ]);
    expect(idsOf(await repository.search({ categoryIds: ["cat-2"], limit: 20 }))).toEqual([]);
    expect(idsOf(await repository.search({ text: "cambio", limit: 20 }))).toEqual(["srv-1"]);
    expect(idsOf(await repository.search({ text: "otro", limit: 20 }))).toEqual([]);
  });

  it("deja de encontrar el servicio eliminado", async () => {
    const repository = new InMemoryServiceRepository("catalogo-test");
    await repository.insert(new Service({ id: "srv-1", name: "Cambio de pantalla" }));

    await repository.remove("srv-1");

    expect(await repository.findById("srv-1")).toBeNull();
    expect(await repository.stateOf("srv-1")).toBeNull();
  });

  it("actualiza el índice de categoría y la búsqueda por nombre cuando el servicio cambia", async () => {
    const repository = await repositoryWith([
      new Service({ id: "srv-1", name: "Cambio", categoryId: "cat-1" }),
    ]);
    const updated = new Service({
      id: "srv-1",
      name: "Arreglo",
      categoryId: "cat-2",
    });

    await repository.update(updated, 1);

    expect(idsOf(await repository.search({ categoryIds: ["cat-1"], limit: 20 }))).toEqual([]);
    expect(idsOf(await repository.search({ categoryIds: ["cat-2"], limit: 20 }))).toEqual([
      "srv-1",
    ]);
    expect(idsOf(await repository.search({ text: "arreglo", limit: 20 }))).toEqual(["srv-1"]);
    expect(idsOf(await repository.search({ text: "cambio", limit: 20 }))).toEqual([]);
  });

  it("saca el servicio eliminado de la búsqueda por categoría y global", async () => {
    const repository = await repositoryWith([
      new Service({ id: "srv-cat", name: "Cambio A", categoryId: "cat-1" }),
      new Service({ id: "srv-global", name: "Cambio B" }),
    ]);

    await repository.remove("srv-cat");
    await repository.remove("srv-global");

    expect(idsOf(await repository.search({ categoryIds: ["cat-1"], limit: 20 }))).toEqual([]);
    expect(
      idsOf(await repository.search({ categoryIds: [], includeGlobal: true, limit: 20 })),
    ).toEqual([]);
  });

  it("no falla al eliminar un servicio que no tiene", async () => {
    const repository = new InMemoryServiceRepository("catalogo-test");

    await expect(repository.remove("srv-9")).resolves.toBeUndefined();
    expect(await repository.findById("srv-9")).toBeNull();
  });

  it("findAll devuelve todos los servicios ordenados por id", async () => {
    const repository = await repositoryWith([
      new Service({ id: "srv-c", name: "Zeta" }),
      new Service({ id: "srv-a", name: "Alfa" }),
      new Service({ id: "srv-b", name: "Beta" }),
    ]);

    const all = await repository.findAll();

    expect(all.map((service) => service.id)).toEqual(["srv-a", "srv-b", "srv-c"]);
  });

  it("findAll devuelve una lista vacía cuando no hay servicios", async () => {
    expect(await new InMemoryServiceRepository("catalogo-test").findAll()).toEqual([]);
  });

  it("findById devuelve el agregado completo", async () => {
    const repository = new InMemoryServiceRepository("catalogo-test");
    const variant = new ServiceVariant({
      id: "var-1",
      name: "Pantalla Samsung A02",
      target: [
        { attributeId: "marca", value: "Samsung" },
        { attributeId: "modelo", value: "A02" },
      ],
      estimatedTimeMin: 45,
    });
    const service = new Service({
      id: "srv-1",
      name: "Cambio de pantalla",
      categoryId: "cat-pantallas",
      estimatedTimeMin: 60,
      variants: [variant],
      spareCategoryIds: ["cat-repuestos"],
      sparePartIds: ["art-1", "art-2"],
    });

    await repository.insert(service);

    const found = await repository.findById("srv-1");
    expect(found?.categoryId).toBe("cat-pantallas");
    expect(found?.estimatedTimeMin).toBe(60);
    expect(found?.spareCategoryIds).toEqual(["cat-repuestos"]);
    expect(found?.sparePartIds).toEqual(["art-1", "art-2"]);
    expect(found?.variants).toHaveLength(1);
    expect(found?.variants[0]?.id).toBe("var-1");
    expect(found?.variants[0]?.name).toBe("Pantalla Samsung A02");
    expect(found?.variants[0]?.target).toEqual([
      { attributeId: "marca", value: "Samsung" },
      { attributeId: "modelo", value: "A02" },
    ]);
    expect(found?.variants[0]?.estimatedTimeMin).toBe(45);
  });

  describe("búsqueda", () => {
    it("busca por nombre sin distinguir mayúsculas ni acentos y como substring", async () => {
      const repository = await repositoryWith([
        new Service({ id: "srv-1", name: "Cambio de Pantalla" }),
        new Service({ id: "srv-2", name: "Reparación de placa base" }),
        new Service({ id: "srv-3", name: "Desbloqueo remoto" }),
      ]);

      const upper = await repository.search({ text: "PANTALLA", limit: 20 });
      const lower = await repository.search({ text: "pantalla", limit: 20 });
      const unaccented = await repository.search({ text: "reparacion", limit: 20 });

      expect(idsOf(upper)).toEqual(["srv-1"]);
      expect(idsOf(lower)).toEqual(["srv-1"]);
      expect(idsOf(unaccented)).toEqual(["srv-2"]);
    });

    it("trata el signo de porcentaje como texto literal", async () => {
      const repository = await repositoryWith([
        new Service({ id: "srv-1", name: "Desbloqueo 100% remoto" }),
        new Service({ id: "srv-2", name: "Desbloqueo remoto" }),
      ]);

      const page = await repository.search({ text: "%", limit: 20 });

      expect(idsOf(page)).toEqual(["srv-1"]);
      expect(page.total).toBe(1);
    });

    it("devuelve items vacío y total cero cuando no hay coincidencias", async () => {
      const repository = await repositoryWith([
        new Service({ id: "srv-1", name: "Cambio de pantalla" }),
      ]);

      const page = await repository.search({ text: "inexistente", limit: 20 });

      expect(page.items).toEqual([]);
      expect(page.total).toBe(0);
      expect(page.nextCursor).toBeNull();
    });

    it("sin texto entran todos los servicios", async () => {
      const repository = await repositoryWith([
        new Service({ id: "srv-1", name: "Cambio de pantalla" }),
        new Service({ id: "srv-2", name: "Reparación de placa" }),
      ]);

      const page = await repository.search({ limit: 20 });

      expect(idsOf(page)).toEqual(["srv-1", "srv-2"]);
      expect(page.total).toBe(2);
    });

    it("ordena por nombre plegado y desempata por id", async () => {
      const repository = await repositoryWith([
        new Service({ id: "srv-b", name: "ÁRBOL" }),
        new Service({ id: "srv-a", name: "arbol" }),
        new Service({ id: "srv-c", name: "Banana" }),
        new Service({ id: "srv-d", name: "Zeta" }),
      ]);

      const page = await repository.search({ limit: 20 });

      expect(idsOf(page)).toEqual(["srv-a", "srv-b", "srv-c", "srv-d"]);
    });

    it("filtra por categoryIds y deja afuera los globales sin includeGlobal", async () => {
      const repository = await repositoryWith([
        new Service({ id: "srv-cat1", name: "Cambio A", categoryId: "cat-1" }),
        new Service({ id: "srv-cat2", name: "Cambio B", categoryId: "cat-2" }),
        new Service({ id: "srv-global", name: "Cambio C" }),
      ]);

      const implicit = await repository.search({ categoryIds: ["cat-1"], limit: 20 });
      const explicit = await repository.search({
        categoryIds: ["cat-1"],
        includeGlobal: false,
        limit: 20,
      });

      expect(idsOf(implicit)).toEqual(["srv-cat1"]);
      expect(implicit.total).toBe(1);
      expect(idsOf(explicit)).toEqual(["srv-cat1"]);
    });

    it("incluye los globales cuando includeGlobal es true", async () => {
      const repository = await repositoryWith([
        new Service({ id: "srv-cat1", name: "Cambio A", categoryId: "cat-1" }),
        new Service({ id: "srv-cat2", name: "Cambio B", categoryId: "cat-2" }),
        new Service({ id: "srv-global", name: "Cambio C" }),
      ]);

      const page = await repository.search({
        categoryIds: ["cat-1"],
        includeGlobal: true,
        limit: 20,
      });

      expect(idsOf(page)).toEqual(["srv-cat1", "srv-global"]);
      expect(page.total).toBe(2);
    });

    it("con categoryIds vacío y sin includeGlobal no coincide con ninguno", async () => {
      const repository = await repositoryWith([
        new Service({ id: "srv-cat1", name: "Cambio A", categoryId: "cat-1" }),
        new Service({ id: "srv-global", name: "Cambio B" }),
      ]);

      const page = await repository.search({ categoryIds: [], limit: 20 });

      expect(page.items).toEqual([]);
      expect(page.total).toBe(0);
      expect(page.nextCursor).toBeNull();
    });

    it("con categoryIds vacío e includeGlobal true entran solo los globales", async () => {
      const repository = await repositoryWith([
        new Service({ id: "srv-cat1", name: "Cambio A", categoryId: "cat-1" }),
        new Service({ id: "srv-global-1", name: "Cambio B" }),
        new Service({ id: "srv-global-2", name: "Cambio C" }),
      ]);

      const page = await repository.search({
        categoryIds: [],
        includeGlobal: true,
        limit: 20,
      });

      expect(idsOf(page)).toEqual(["srv-global-1", "srv-global-2"]);
      expect(page.total).toBe(2);
    });

    it("sin categoryIds entran todos incluidos los globales", async () => {
      const repository = await repositoryWith([
        new Service({ id: "srv-cat1", name: "Cambio A", categoryId: "cat-1" }),
        new Service({ id: "srv-global", name: "Cambio B" }),
      ]);

      const page = await repository.search({ includeGlobal: false, limit: 20 });

      expect(idsOf(page)).toEqual(["srv-cat1", "srv-global"]);
      expect(page.total).toBe(2);
    });

    it("combina text con categoryIds e includeGlobal", async () => {
      const repository = await repositoryWith([
        new Service({ id: "srv-1", name: "Cambio de pantalla", categoryId: "cat-1" }),
        new Service({ id: "srv-2", name: "Cambio de pantalla global" }),
        new Service({ id: "srv-3", name: "Cambio de batería", categoryId: "cat-1" }),
        new Service({ id: "srv-4", name: "Cambio de pantalla", categoryId: "cat-2" }),
      ]);

      const withGlobal = await repository.search({
        text: "pantalla",
        categoryIds: ["cat-1"],
        includeGlobal: true,
        limit: 20,
      });
      const withoutGlobal = await repository.search({
        text: "pantalla",
        categoryIds: ["cat-1"],
        limit: 20,
      });

      expect(idsOf(withGlobal)).toEqual(["srv-1", "srv-2"]);
      expect(withGlobal.total).toBe(2);
      expect(idsOf(withoutGlobal)).toEqual(["srv-1"]);
      expect(withoutGlobal.total).toBe(1);
    });
  });

  describe("paginación por cursor", () => {
    const fiveServices = (): readonly Service[] => [
      new Service({ id: "srv-1", name: "Servicio 1" }),
      new Service({ id: "srv-2", name: "Servicio 2" }),
      new Service({ id: "srv-3", name: "Servicio 3" }),
      new Service({ id: "srv-4", name: "Servicio 4" }),
      new Service({ id: "srv-5", name: "Servicio 5" }),
    ];

    it("pagina con cursor sin repetir ni saltear hasta la última página", async () => {
      const repository = await repositoryWith(fiveServices());

      const first = await repository.search({ limit: 2 });
      expect(idsOf(first)).toEqual(["srv-1", "srv-2"]);
      expect(first.total).toBe(5);
      expect(first.nextCursor).not.toBeNull();
      expect(cursorOf(first.nextCursor ?? "")).toEqual({
        nameFolded: "servicio 2",
        id: "srv-2",
      });

      const second = await repository.search({
        limit: 2,
        cursor: cursorOf(first.nextCursor ?? ""),
      });
      expect(idsOf(second)).toEqual(["srv-3", "srv-4"]);
      expect(second.total).toBe(5);
      expect(second.nextCursor).not.toBeNull();
      expect(cursorOf(second.nextCursor ?? "")).toEqual({
        nameFolded: "servicio 4",
        id: "srv-4",
      });

      const third = await repository.search({
        limit: 2,
        cursor: cursorOf(second.nextCursor ?? ""),
      });
      expect(idsOf(third)).toEqual(["srv-5"]);
      expect(third.total).toBe(5);
      expect(third.nextCursor).toBeNull();
    });

    it("el cursor keyset con dos servicios del mismo nameFolded no repite ni saltea", async () => {
      const repository = await repositoryWith([
        new Service({ id: "srv-0", name: "Cambio de batería" }),
        new Service({ id: "srv-b", name: "Cambio de pantalla" }),
        new Service({ id: "srv-a", name: "CAMBIO DE PANTALLA" }),
        new Service({ id: "srv-z", name: "Reparación" }),
      ]);

      const first = await repository.search({ limit: 2 });
      expect(idsOf(first)).toEqual(["srv-0", "srv-a"]);
      expect(cursorOf(first.nextCursor ?? "")).toEqual({
        nameFolded: "cambio de pantalla",
        id: "srv-a",
      });

      const second = await repository.search({
        limit: 2,
        cursor: cursorOf(first.nextCursor ?? ""),
      });
      expect(idsOf(second)).toEqual(["srv-b", "srv-z"]);
      expect(second.nextCursor).toBeNull();
    });

    it("una página con cursor más allá del final da items vacío con total intacto", async () => {
      const repository = await repositoryWith(fiveServices());

      const page = await repository.search({
        limit: 2,
        cursor: { nameFolded: "servicio 5", id: "srv-5" },
      });

      expect(page.items).toEqual([]);
      expect(page.total).toBe(5);
      expect(page.nextCursor).toBeNull();
    });

    it("limit exacto a las filas sin cursor no emite cursor", async () => {
      const repository = await repositoryWith(fiveServices());

      const page = await repository.search({ limit: 5 });

      expect(idsOf(page)).toEqual(["srv-1", "srv-2", "srv-3", "srv-4", "srv-5"]);
      expect(page.nextCursor).toBeNull();
    });

    it("limit exacto a las filas restantes con cursor no emite cursor", async () => {
      const repository = await repositoryWith(fiveServices());

      const page = await repository.search({
        limit: 3,
        cursor: { nameFolded: "servicio 2", id: "srv-2" },
      });

      expect(idsOf(page)).toEqual(["srv-3", "srv-4", "srv-5"]);
      expect(page.total).toBe(5);
      expect(page.nextCursor).toBeNull();
    });

    it("el nextCursor es estable entre dos búsquedas iguales", async () => {
      const repository = await repositoryWith(fiveServices());

      const first = await repository.search({ limit: 2 });
      const second = await repository.search({ limit: 2 });

      expect(first.nextCursor).toBe(second.nextCursor);
      expect(first.nextCursor).toBe(encodeServiceCursor({ nameFolded: "servicio 2", id: "srv-2" }));
    });
  });
});
