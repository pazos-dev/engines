import { describe, expect, it } from "vitest";

import Service from "../../../../src/core/domain/service/service.js";
import {
  InvalidServiceError,
  ServiceVariantAmbiguousError,
} from "../../../../src/core/domain/service/serviceErrors.js";
import ServiceVariant, {
  resolveServiceVariant,
  type ServiceTargetValue,
} from "../../../../src/core/domain/service/serviceVariant.js";
import { elementAt } from "../../../support/elementAt.js";

const pair = (attributeId: string, value: string): ServiceTargetValue => ({
  attributeId,
  value,
});

const variantOf = (
  id: string,
  target: readonly ServiceTargetValue[] = [pair("at-marca", "Samsung")],
): ServiceVariant => new ServiceVariant({ id, name: `Variante ${id}`, target });

const serviceWith = (variants: readonly ServiceVariant[]): Service =>
  new Service({ id: "srv-1", name: "Reparación", variants });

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

const ambiguityOf = (build: () => unknown): ServiceVariantAmbiguousError => {
  try {
    build();
  } catch (error) {
    if (error instanceof ServiceVariantAmbiguousError) {
      return error;
    }

    throw error;
  }

  throw new Error("se esperaba una ambigüedad de variantes");
};

describe("ServiceVariant", () => {
  it("expone los datos recibidos", () => {
    const built = new ServiceVariant({
      id: "v-1",
      name: "Samsung",
      target: [pair("at-marca", "Samsung")],
      estimatedTimeMin: 30,
    });

    expect(built.id).toBe("v-1");
    expect(built.name).toBe("Samsung");
    expect(built.target).toEqual([pair("at-marca", "Samsung")]);
    expect(built.estimatedTimeMin).toBe(30);
  });

  it("deja el tiempo estimado en null si se omite", () => {
    expect(variantOf("v-1").estimatedTimeMin).toBeNull();
  });

  it("conserva el valor crudo del objetivo", () => {
    const built = variantOf("v-1", [pair("at-marca", "  Samsung  ")]);

    expect(elementAt(built.target, 0).value).toBe("  Samsung  ");
  });

  it("rechaza un objetivo vacío", () => {
    const error = rejectionOf(() => variantOf("v-1", []));

    expect(error.code).toBe("SERVICE_INVALID");
  });

  it("rechaza un atributo repetido en el objetivo", () => {
    const error = rejectionOf(() =>
      variantOf("v-1", [pair("at-marca", "Samsung"), pair("at-marca", "Xiaomi")]),
    );

    expect(error.code).toBe("SERVICE_INVALID");
  });

  it("rechaza un valor o un id de atributo vacíos", () => {
    expect(rejectionOf(() => variantOf("v-1", [pair("at-marca", "   ")])).code).toBe(
      "SERVICE_INVALID",
    );
    expect(rejectionOf(() => variantOf("v-1", [pair("", "Samsung")])).code).toBe("SERVICE_INVALID");
  });

  it("rechaza un objetivo que no es una lista", () => {
    const error = rejectionOf(
      () =>
        new ServiceVariant({
          id: "v-1",
          name: "Samsung",
          target: null as unknown as readonly ServiceTargetValue[],
        }),
    );

    expect(error.code).toBe("SERVICE_INVALID");
  });

  it("cuenta la especificidad como la cantidad de pares", () => {
    const built = variantOf("v-1", [pair("at-marca", "Samsung"), pair("at-modelo", "A02")]);

    expect(built.specificity).toBe(2);
  });

  it("cubre un equipo plegado cuando todos los pares del objetivo coinciden", () => {
    const variant = variantOf("v-1", [pair("at-marca", "  SAMSÚNG "), pair("at-modelo", "A02")]);

    expect(
      variant.matches(
        new Map([
          ["at-marca", "samsung"],
          ["at-modelo", "a02"],
        ]),
      ),
    ).toBe(true);
    expect(variant.matches(new Map([["at-marca", "samsung"]]))).toBe(false);
    expect(
      variant.matches(
        new Map([
          ["at-marca", "samsung"],
          ["at-modelo", "a03"],
        ]),
      ),
    ).toBe(false);
  });

  it("calcula una firma plegada estable e independiente del orden de los pares", () => {
    const left = new ServiceVariant({
      id: "v-1",
      name: "Uno",
      target: [pair("at-marca", "Samsung"), pair("at-modelo", "A02")],
    });
    const right = new ServiceVariant({
      id: "v-2",
      name: "Dos",
      target: [pair("at-modelo", "  a02 "), pair("at-marca", "SAMSÚNG")],
    });
    const other = variantOf("v-3", [pair("at-marca", "Samsung")]);

    expect(left.signature).toBe(right.signature);
    expect(left.signature).not.toBe(other.signature);
  });

  it.each([0, -1, 2.5, Number.NaN, "30"])(
    "rechaza un tiempo estimado inválido: %s",
    (estimatedTimeMin) => {
      const error = rejectionOf(
        () =>
          new ServiceVariant({
            id: "v-1",
            name: "Samsung",
            target: [pair("at-marca", "Samsung")],
            estimatedTimeMin: estimatedTimeMin as number,
          }),
      );

      expect(error.code).toBe("SERVICE_INVALID");
    },
  );
});

describe("resolveServiceVariant", () => {
  it("devuelve null para un servicio sin variantes", () => {
    const service = new Service({ id: "srv-1", name: "General" });

    expect(resolveServiceVariant(service, [pair("at-marca", "Samsung")])).toBeNull();
  });

  it("devuelve la variante que cubre el equipo por marca con comparación plegada", () => {
    const variant = variantOf("v-marca", [pair("at-marca", "Samsung")]);
    const service = serviceWith([variant]);

    expect(resolveServiceVariant(service, [pair("at-marca", "  samsúng ")])).toBe(variant);
  });

  it("elige la variante de más pares cuando varias cubren el equipo", () => {
    const brand = variantOf("v-marca", [pair("at-marca", "Samsung")]);
    const model = variantOf("v-modelo", [pair("at-marca", "Samsung"), pair("at-modelo", "A02")]);
    const service = serviceWith([brand, model]);

    expect(
      resolveServiceVariant(service, [pair("at-marca", "Samsung"), pair("at-modelo", "A02")]),
    ).toBe(model);
    expect(resolveServiceVariant(service, [pair("at-marca", "Samsung")])).toBe(brand);
  });

  it("devuelve null cuando ninguna variante cubre el equipo", () => {
    const variant = variantOf("v-apple", [pair("at-marca", "Apple")]);
    const service = serviceWith([variant]);

    expect(resolveServiceVariant(service, [pair("at-marca", "Samsung")])).toBeNull();
  });

  it("lanza ServiceVariantAmbiguousError cuando dos variantes empatan cubriendo el equipo", () => {
    const color = variantOf("v-color", [pair("at-marca", "Samsung"), pair("at-color", "Negro")]);
    const model = variantOf("v-modelo", [pair("at-marca", "Samsung"), pair("at-modelo", "A02")]);
    const service = serviceWith([color, model]);
    const equipment = [
      pair("at-marca", "Samsung"),
      pair("at-color", "Negro"),
      pair("at-modelo", "A02"),
    ];

    const error = ambiguityOf(() => resolveServiceVariant(service, equipment));

    expect(error).toBeInstanceOf(ServiceVariantAmbiguousError);
    expect(error.code).toBe("SERVICE_VARIANT_AMBIGUOUS");
    expect(error.message).toContain("srv-1");
  });

  it("acepta un equipo vacío y no cubre ninguna variante", () => {
    const service = serviceWith([variantOf("v-1")]);

    expect(resolveServiceVariant(service, [])).toBeNull();
  });

  it("rechaza un equipo con un atributo repetido", () => {
    const service = serviceWith([variantOf("v-1")]);

    const error = rejectionOf(() =>
      resolveServiceVariant(service, [pair("at-marca", "Samsung"), pair("at-marca", "Apple")]),
    );

    expect(error.code).toBe("SERVICE_INVALID");
  });

  it("rechaza un equipo con un par vacío", () => {
    const service = serviceWith([variantOf("v-1")]);

    const error = rejectionOf(() => resolveServiceVariant(service, [pair("at-marca", "   ")]));

    expect(error.code).toBe("SERVICE_INVALID");
  });
});
