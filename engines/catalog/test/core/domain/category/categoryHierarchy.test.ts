import { describe, expect, it } from "vitest";

import { InvalidCategoryError } from "../../../../src/core/domain/category/categoryErrors.js";
import {
  mergeAttributeIds,
  resolveEffectiveAttributeIds,
} from "../../../../src/core/domain/category/categoryHierarchy.js";

const node = (id: string, ownAttributeIds: readonly string[], parentId: string | null = null) => ({
  id,
  parentId,
  ownAttributeIds,
});

describe("resolveEffectiveAttributeIds", () => {
  it("ordena los atributos de la raíz a la categoría actual", () => {
    const chain = [
      node("cat-dispositivo", ["a-marca", "a-modelo"]),
      node("cat-pantalla", ["a-pulgada"], "cat-dispositivo"),
      node("cat-pantalla-tactil", ["a-tactil"], "cat-pantalla"),
    ];

    expect(resolveEffectiveAttributeIds(chain)).toEqual([
      "a-marca",
      "a-modelo",
      "a-pulgada",
      "a-tactil",
    ]);
  });

  it("no asume una profundidad fija", () => {
    const chain = Array.from({ length: 12 }, (_, depth) =>
      node(`cat-${depth}`, [`a-${depth}`], depth === 0 ? null : `cat-${depth - 1}`),
    );

    expect(resolveEffectiveAttributeIds(chain)).toEqual(
      Array.from({ length: 12 }, (_, depth) => `a-${depth}`),
    );
  });

  it("una sola categoría devuelve sus propios atributos", () => {
    expect(resolveEffectiveAttributeIds([node("cat-1", ["a1", "a2"])])).toEqual(["a1", "a2"]);
  });

  it("una categoría sin atributos devuelve una lista vacía", () => {
    expect(resolveEffectiveAttributeIds([node("cat-1", [])])).toEqual([]);
  });

  it("rechaza un atributo heredado repetido y nombra el atributo", () => {
    const chain = [
      node("cat-dispositivo", ["a-marca", "a-modelo"]),
      node("cat-pantalla", ["a-marca", "a-pulgada"], "cat-dispositivo"),
    ];

    expect(() => resolveEffectiveAttributeIds(chain)).toThrow(InvalidCategoryError);
    expect(() => resolveEffectiveAttributeIds(chain)).toThrow("a-marca");
  });

  it("rechaza el duplicado aunque el atributo nazca en una categoría intermedia", () => {
    const chain = [
      node("cat-dispositivo", ["a-marca"]),
      node("cat-pantalla", ["a-pulgada"], "cat-dispositivo"),
      node("cat-pantalla-tactil", ["a-pulgada", "a-tactil"], "cat-pantalla"),
    ];

    expect(() => resolveEffectiveAttributeIds(chain)).toThrow(InvalidCategoryError);
  });
});

describe("mergeAttributeIds", () => {
  it("concatena heredados y propios en orden", () => {
    expect(mergeAttributeIds("cat-2", ["a-marca", "a-modelo"], ["a-pulgada"])).toEqual([
      "a-marca",
      "a-modelo",
      "a-pulgada",
    ]);
  });

  it("rechaza un propio que repite un heredado", () => {
    expect(() => mergeAttributeIds("cat-2", ["a-marca"], ["a-marca"])).toThrow(
      InvalidCategoryError,
    );
    expect(() => mergeAttributeIds("cat-2", ["a-marca"], ["a-marca"])).toThrow("a-marca");
  });

  it("sin heredados devuelve los propios", () => {
    expect(mergeAttributeIds("cat-1", [], ["a1"])).toEqual(["a1"]);
  });
});
