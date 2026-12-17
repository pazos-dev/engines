import { describe, expect, it } from "vitest";

import {
  copyServiceUpdateInput,
  representsSameService,
} from "../../../../src/core/application/service/serviceIdempotency.js";
import type {
  ServiceVariantInput,
  UpdateServiceInput,
} from "../../../../src/core/application/service/serviceCommands.js";
import Service from "../../../../src/core/domain/service/service.js";
import ServiceVariant, {
  type ServiceTargetValue,
} from "../../../../src/core/domain/service/serviceVariant.js";

/** Un servicio con una variante por marca: la base de las comparaciones. */
const serviceOf = (
  overrides: Partial<{
    name: string;
    categoryId: string | null;
    estimatedTimeMin: number | null;
    variants: readonly ServiceVariant[];
    spareCategoryIds: readonly string[];
    sparePartIds: readonly string[];
  }> = {},
): Service =>
  new Service({
    id: "srv-1",
    name: "Cambio de pantalla",
    categoryId: "cat-pant",
    estimatedTimeMin: 60,
    variants: [
      new ServiceVariant({
        id: "var-1",
        name: "Pantalla Samsung",
        target: [{ attributeId: "at-marca", value: "Samsung" }],
        estimatedTimeMin: 45,
      }),
    ],
    spareCategoryIds: ["cat-rep"],
    sparePartIds: ["art-1"],
    ...overrides,
  });

const pair = (attributeId: string, value: string): ServiceTargetValue => ({
  attributeId,
  value,
});

describe("representsSameService", () => {
  it("considera iguales dos servicios con el objetivo en distinto orden", () => {
    const target: readonly ServiceTargetValue[] = [
      pair("at-marca", "Samsung"),
      pair("at-modelo", "A02"),
    ];
    const stored = serviceOf({
      variants: [new ServiceVariant({ id: "var-1", name: "Pantalla Samsung A02", target })],
    });
    const candidate = serviceOf({
      variants: [
        new ServiceVariant({
          id: "var-9",
          name: "Pantalla Samsung A02",
          target: target.toReversed(),
        }),
      ],
    });

    expect(representsSameService(stored, candidate, [undefined])).toBe(true);
  });

  it("no considera iguales valores crudos con distinta capitalización", () => {
    const stored = serviceOf({
      variants: [
        new ServiceVariant({
          id: "var-1",
          name: "Pantalla Samsung",
          target: [pair("at-marca", "Samsung")],
        }),
      ],
    });
    const candidate = serviceOf({
      variants: [
        new ServiceVariant({
          id: "var-1",
          name: "Pantalla Samsung",
          target: [pair("at-marca", "SAMSUNG")],
        }),
      ],
    });

    expect(representsSameService(stored, candidate, ["var-1"])).toBe(false);
  });

  it("ignora el id de la variante generado cuando el llamador no lo informó", () => {
    const stored = serviceOf();
    const candidate = serviceOf({
      variants: [
        new ServiceVariant({
          id: "var-generada",
          name: "Pantalla Samsung",
          target: [pair("at-marca", "Samsung")],
          estimatedTimeMin: 45,
        }),
      ],
    });

    expect(representsSameService(stored, candidate, [undefined])).toBe(true);
  });

  it("rechaza cuando el id informado de la variante no coincide con el guardado", () => {
    const stored = serviceOf();
    const candidate = serviceOf({
      variants: [
        new ServiceVariant({
          id: "var-informada",
          name: "Pantalla Samsung",
          target: [pair("at-marca", "Samsung")],
          estimatedTimeMin: 45,
        }),
      ],
    });

    expect(representsSameService(stored, candidate, ["var-informada"])).toBe(false);
  });

  it("considera iguales cuando el id informado de la variante coincide", () => {
    const stored = serviceOf();
    const candidate = serviceOf({
      variants: [
        new ServiceVariant({
          id: "var-1",
          name: "Pantalla Samsung",
          target: [pair("at-marca", "Samsung")],
          estimatedTimeMin: 45,
        }),
      ],
    });

    expect(representsSameService(stored, candidate, ["var-1"])).toBe(true);
  });

  it("rechaza servicios con distinta cantidad de variantes", () => {
    const stored = serviceOf();
    const candidate = serviceOf({
      variants: [
        new ServiceVariant({
          id: "var-1",
          name: "Pantalla Samsung",
          target: [pair("at-marca", "Samsung")],
          estimatedTimeMin: 45,
        }),
        new ServiceVariant({
          id: "var-2",
          name: "Pantalla Samsung A02",
          target: [pair("at-marca", "Samsung"), pair("at-modelo", "A02")],
        }),
      ],
    });

    expect(representsSameService(stored, candidate, [undefined, undefined])).toBe(false);
  });

  it("rechaza repuestos extra en distinto orden", () => {
    const stored = serviceOf({ sparePartIds: ["art-1", "art-2"] });
    const candidate = serviceOf({ sparePartIds: ["art-2", "art-1"] });

    expect(representsSameService(stored, candidate, [undefined])).toBe(false);
  });

  it("rechaza categorías de repuesto en distinto orden", () => {
    const stored = serviceOf({ spareCategoryIds: ["cat-rep", "cat-otra"] });
    const candidate = serviceOf({ spareCategoryIds: ["cat-otra", "cat-rep"] });

    expect(representsSameService(stored, candidate, [undefined])).toBe(false);
  });

  it("rechaza cambios de nombre, categoría, tiempo o variante", () => {
    const stored = serviceOf();
    const differentName = serviceOf({ name: "Cambio de batería" });
    const differentCategory = serviceOf({ categoryId: "cat-otra" });
    const differentTime = serviceOf({ estimatedTimeMin: 30 });
    const differentVariantName = serviceOf({
      variants: [
        new ServiceVariant({
          id: "var-1",
          name: "Otra pantalla",
          target: [pair("at-marca", "Samsung")],
          estimatedTimeMin: 45,
        }),
      ],
    });
    const differentVariantTime = serviceOf({
      variants: [
        new ServiceVariant({
          id: "var-1",
          name: "Pantalla Samsung",
          target: [pair("at-marca", "Samsung")],
          estimatedTimeMin: 30,
        }),
      ],
    });

    for (const candidate of [
      differentName,
      differentCategory,
      differentTime,
      differentVariantName,
      differentVariantTime,
    ]) {
      expect(representsSameService(stored, candidate, [undefined])).toBe(false);
    }
  });
});

describe("copyServiceUpdateInput", () => {
  it("copia listas, variantes y objetivos para que mutar el original no cambie la copia", () => {
    const marcaPair = { attributeId: "at-marca", value: "Samsung" };
    const target = [marcaPair];
    const variant = { id: "var-1", name: "Pantalla Samsung", target, estimatedTimeMin: 45 };
    const variants: ServiceVariantInput[] = [variant];
    const spareCategoryIds = ["cat-rep"];
    const sparePartIds = ["art-1"];

    const copied = copyServiceUpdateInput({
      name: "Cambio de pantalla",
      categoryId: "cat-pant",
      estimatedTimeMin: 60,
      variants,
      spareCategoryIds,
      sparePartIds,
    });

    marcaPair.value = "Mutado";
    target.push({ attributeId: "at-modelo", value: "A02" });
    variant.name = "Mutada";
    variant.id = "var-mutada";
    variants.push({
      id: "var-nueva",
      name: "Otra",
      target: [{ attributeId: "at-marca", value: "Apple" }],
      estimatedTimeMin: null,
    });
    spareCategoryIds.push("cat-otra");
    sparePartIds.push("art-2");

    expect(copied).toEqual({
      name: "Cambio de pantalla",
      categoryId: "cat-pant",
      estimatedTimeMin: 60,
      variants: [
        {
          id: "var-1",
          name: "Pantalla Samsung",
          target: [{ attributeId: "at-marca", value: "Samsung" }],
          estimatedTimeMin: 45,
        },
      ],
      spareCategoryIds: ["cat-rep"],
      sparePartIds: ["art-1"],
    });
  });

  it("tolera formas no-lista sin lanzar y las devuelve tal cual", () => {
    const input = {
      variants: null,
      spareCategoryIds: null,
      sparePartIds: "no-es-lista",
    } as unknown as UpdateServiceInput;

    const copied = copyServiceUpdateInput(input);

    expect(copied.variants).toBeNull();
    expect(copied.spareCategoryIds).toBeNull();
    expect(copied.sparePartIds).toBe("no-es-lista");
  });

  it("tolera un objetivo que no es lista y lo devuelve tal cual", () => {
    const variants = [
      {
        name: "Variante",
        target: null,
      },
    ] as unknown as NonNullable<UpdateServiceInput["variants"]>;

    const copied = copyServiceUpdateInput({ variants });

    expect(copied.variants?.[0]?.target).toBeNull();
  });
});
