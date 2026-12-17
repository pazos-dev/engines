import { describe, expect, it } from "vitest";

import Service, { type ServiceData } from "../../../../src/core/domain/service/service.js";
import { InvalidServiceError } from "../../../../src/core/domain/service/serviceErrors.js";
import ServiceVariant from "../../../../src/core/domain/service/serviceVariant.js";
import { elementAt } from "../../../support/elementAt.js";

const pair = (attributeId: string, value: string) => ({ attributeId, value });

const variantOf = (id: string, target = [pair("at-marca", "Samsung")]): ServiceVariant =>
  new ServiceVariant({ id, name: `Variante ${id}`, target });

const serviceOf = (overrides: Partial<ServiceData> = {}): Service =>
  new Service({ id: "srv-1", name: "Cambio de pantalla", ...overrides });

const rejectionOf = (build: () => unknown): InvalidServiceError => {
  try {
    build();
  } catch (error) {
    if (error instanceof InvalidServiceError) {
      return error;
    }

    throw error;
  }

  throw new Error("se esperaba un rechazo del dominio");
};

describe("Service", () => {
  it("expone los datos recibidos", () => {
    const variant = variantOf("v-1");
    const built = serviceOf({
      categoryId: "cat-1",
      estimatedTimeMin: 45,
      variants: [variant],
      spareCategoryIds: ["cat-spare"],
      sparePartIds: ["art-1"],
    });

    expect(built.id).toBe("srv-1");
    expect(built.name).toBe("Cambio de pantalla");
    expect(built.categoryId).toBe("cat-1");
    expect(built.estimatedTimeMin).toBe(45);
    expect(built.variants).toHaveLength(1);
    expect(elementAt(built.variants, 0)).toBe(variant);
    expect(built.spareCategoryIds).toEqual(["cat-spare"]);
    expect(built.sparePartIds).toEqual(["art-1"]);
  });

  it("completa los valores por omisión", () => {
    const built = serviceOf();

    expect(built.categoryId).toBeNull();
    expect(built.estimatedTimeMin).toBeNull();
    expect(built.variants).toEqual([]);
    expect(built.spareCategoryIds).toEqual([]);
    expect(built.sparePartIds).toEqual([]);
  });

  it("rechaza un id vacío con su mensaje y código", () => {
    const error = rejectionOf(() => serviceOf({ id: "   " }));

    expect(error).toBeInstanceOf(InvalidServiceError);
    expect(error.code).toBe("SERVICE_INVALID");
    expect(error.message).toContain("el id no puede estar vacío");
  });

  it("rechaza un nombre vacío con su mensaje y código", () => {
    const error = rejectionOf(() => serviceOf({ name: "" }));

    expect(error).toBeInstanceOf(InvalidServiceError);
    expect(error.code).toBe("SERVICE_INVALID");
    expect(error.message).toContain("el nombre no puede estar vacío");
  });

  it("acepta una categoría nula", () => {
    expect(serviceOf({ categoryId: null }).categoryId).toBeNull();
  });

  it("rechaza una categoría vacía", () => {
    const error = rejectionOf(() => serviceOf({ categoryId: "  " }));

    expect(error.code).toBe("SERVICE_INVALID");
  });

  it("rechaza variantes y listas nulas o no válidas en runtime", () => {
    const cases: Array<Partial<ServiceData>> = [
      { variants: null as unknown as ServiceVariant[] },
      { variants: "no-lista" as unknown as ServiceVariant[] },
      { variants: [null] as unknown as ServiceVariant[] },
      { variants: [{ id: "v-1" }] as unknown as ServiceVariant[] },
      { spareCategoryIds: null as unknown as string[] },
      { spareCategoryIds: "cat-1" as unknown as string[] },
      { sparePartIds: null as unknown as string[] },
      { sparePartIds: [null] as unknown as string[] },
    ];

    for (const overrides of cases) {
      expect(rejectionOf(() => serviceOf(overrides)).code).toBe("SERVICE_INVALID");
    }
  });

  it("rechaza textos obligatorios y categoría que no son texto en runtime", () => {
    expect(rejectionOf(() => serviceOf({ id: null as unknown as string })).code).toBe(
      "SERVICE_INVALID",
    );
    expect(rejectionOf(() => serviceOf({ name: 42 as unknown as string })).code).toBe(
      "SERVICE_INVALID",
    );
    expect(rejectionOf(() => serviceOf({ categoryId: 7 as unknown as string })).code).toBe(
      "SERVICE_INVALID",
    );
  });

  it("no comparte los arreglos ni el objetivo original con quien construye", () => {
    const target = [pair("at-marca", "Samsung")];
    const variant = new ServiceVariant({ id: "v-1", name: "Marca", target });
    const variants = [variant];
    const spareCategoryIds = ["cat-1"];
    const sparePartIds = ["art-1"];

    const built = serviceOf({ variants, spareCategoryIds, sparePartIds });
    variants.push(variantOf("v-2", [pair("at-marca", "Xiaomi")]));
    elementAt(target, 0).value = "Xiaomi";
    spareCategoryIds.push("cat-2");
    sparePartIds.push("art-2");

    expect(built.variants).toHaveLength(1);
    expect(elementAt(built.variants, 0).target).toEqual([pair("at-marca", "Samsung")]);
    expect(built.spareCategoryIds).toEqual(["cat-1"]);
    expect(built.sparePartIds).toEqual(["art-1"]);
  });

  it("no deja mutar los arreglos devueltos ni reasignar los datos", () => {
    const variant = variantOf("v-1");
    const built = serviceOf({
      categoryId: "cat-1",
      estimatedTimeMin: 45,
      variants: [variant],
      spareCategoryIds: ["cat-spare"],
      sparePartIds: ["art-1"],
    });

    expect(() => {
      (built.variants as ServiceVariant[]).push(variant);
    }).toThrow(TypeError);
    expect(() => {
      (built.spareCategoryIds as string[]).push("cat-9");
    }).toThrow(TypeError);
    expect(() => {
      (built.sparePartIds as string[]).push("art-9");
    }).toThrow(TypeError);

    expect(Reflect.set(built, "id", "srv-9")).toBe(false);
    expect(Reflect.set(built, "name", "Otro")).toBe(false);
    expect(Reflect.set(built, "categoryId", "cat-9")).toBe(false);
    expect(Reflect.set(built, "estimatedTimeMin", 90)).toBe(false);
    expect(Reflect.set(built, "variants", [])).toBe(false);
    expect(Reflect.set(built, "spareCategoryIds", [])).toBe(false);
    expect(Reflect.set(built, "sparePartIds", [])).toBe(false);

    expect(built.id).toBe("srv-1");
    expect(built.name).toBe("Cambio de pantalla");
    expect(built.categoryId).toBe("cat-1");
    expect(built.estimatedTimeMin).toBe(45);
    expect(built.variants).toHaveLength(1);
    expect(built.spareCategoryIds).toEqual(["cat-spare"]);
    expect(built.sparePartIds).toEqual(["art-1"]);
  });

  it("deduplica categorías de repuesto y repuestos extra conservando el orden", () => {
    const built = serviceOf({
      spareCategoryIds: ["cat-2", "cat-1", "cat-2"],
      sparePartIds: ["art-2", "art-1", "art-2"],
    });

    expect(built.spareCategoryIds).toEqual(["cat-2", "cat-1"]);
    expect(built.sparePartIds).toEqual(["art-2", "art-1"]);
  });

  it("rechaza ids vacíos en las listas de repuestos", () => {
    expect(rejectionOf(() => serviceOf({ spareCategoryIds: ["cat-1", " "] })).code).toBe(
      "SERVICE_INVALID",
    );
    expect(rejectionOf(() => serviceOf({ sparePartIds: [""] })).code).toBe("SERVICE_INVALID");
  });

  it("rechaza dos variantes con el mismo objetivo plegado en mayúsculas, acentos o espacios", () => {
    const first = variantOf("v-1", [pair("at-marca", "Samsung")]);
    const second = variantOf("v-2", [pair("at-marca", "  SAMSÚNG ")]);

    const error = rejectionOf(() => serviceOf({ variants: [first, second] }));

    expect(error.code).toBe("SERVICE_INVALID");
    expect(error.message).toContain("v-2");
  });

  it("rechaza dos variantes con el mismo objetivo plegado en otro orden", () => {
    const first = variantOf("v-1", [pair("at-marca", "Samsung"), pair("at-modelo", "A02")]);
    const second = variantOf("v-2", [pair("at-modelo", "a02"), pair("at-marca", "samsúng")]);

    const error = rejectionOf(() => serviceOf({ variants: [first, second] }));

    expect(error.code).toBe("SERVICE_INVALID");
    expect(error.message).toContain("v-2");
  });

  it("acepta dos variantes con objetivos distintos", () => {
    const built = serviceOf({
      variants: [
        variantOf("v-1", [pair("at-marca", "Samsung")]),
        variantOf("v-2", [pair("at-marca", "Xiaomi")]),
      ],
    });

    expect(built.variants).toHaveLength(2);
  });

  it("acepta el tiempo estimado omitido, nulo y entero positivo", () => {
    expect(serviceOf().estimatedTimeMin).toBeNull();
    expect(serviceOf({ estimatedTimeMin: null }).estimatedTimeMin).toBeNull();
    expect(serviceOf({ estimatedTimeMin: 45 }).estimatedTimeMin).toBe(45);
  });

  it.each([0, -5, 1.5, Number.NaN, "30"])(
    "rechaza un tiempo estimado inválido: %s",
    (estimatedTimeMin) => {
      const error = rejectionOf(() => serviceOf({ estimatedTimeMin: estimatedTimeMin as number }));

      expect(error.code).toBe("SERVICE_INVALID");
    },
  );

  it("publica un código de error estable", () => {
    expect(rejectionOf(() => serviceOf({ id: " " }))).toMatchObject({ code: "SERVICE_INVALID" });
  });
});
