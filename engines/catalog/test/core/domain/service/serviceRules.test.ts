import { describe, expect, it } from "vitest";

import Service from "../../../../src/core/domain/service/service.js";
import ServiceRules from "../../../../src/core/domain/service/serviceRules.js";
import ServiceVariant, {
  type ServiceTargetValue,
} from "../../../../src/core/domain/service/serviceVariant.js";

const pair = (attributeId: string, value: string): ServiceTargetValue => ({
  attributeId,
  value,
});

describe("ServiceRules", () => {
  it("reconoce texto no vacío y rechaza el resto", () => {
    expect(ServiceRules.isNonEmptyText("Samsung")).toBe(true);
    expect(ServiceRules.isNonEmptyText("  ")).toBe(false);
    expect(ServiceRules.isNonEmptyText("")).toBe(false);
    expect(ServiceRules.isNonEmptyText(null)).toBe(false);
    expect(ServiceRules.isNonEmptyText(42)).toBe(false);
    expect(ServiceRules.isNonEmptyText(undefined)).toBe(false);
  });

  it("reconoce enteros positivos y rechaza cero, negativos, decimales y no números", () => {
    expect(ServiceRules.isPositiveInteger(1)).toBe(true);
    expect(ServiceRules.isPositiveInteger(45)).toBe(true);
    expect(ServiceRules.isPositiveInteger(0)).toBe(false);
    expect(ServiceRules.isPositiveInteger(-1)).toBe(false);
    expect(ServiceRules.isPositiveInteger(1.5)).toBe(false);
    expect(ServiceRules.isPositiveInteger(Number.NaN)).toBe(false);
    expect(ServiceRules.isPositiveInteger("30")).toBe(false);
    expect(ServiceRules.isPositiveInteger(null)).toBe(false);
  });

  it("deduplica ids conservando la primera aparición", () => {
    const ids = ["b", "a", "b", "c", "a"];

    expect(ServiceRules.uniqueIds(ids)).toEqual(["b", "a", "c"]);
    expect(ServiceRules.uniqueIds([])).toEqual([]);
    expect(ids).toEqual(["b", "a", "b", "c", "a"]);
  });

  it("pliega el objetivo con la regla de comparación de compatibilidad", () => {
    const folded = ServiceRules.foldedTarget([
      pair("at-marca", "  SAMSÚNG "),
      pair("at-modelo", " A02 "),
    ]);

    expect(folded.get("at-marca")).toBe("samsung");
    expect(folded.get("at-modelo")).toBe("a02");
    expect(folded.size).toBe(2);
  });

  it("firma el objetivo de forma independiente del orden y del plegado", () => {
    const left = ServiceRules.foldedTarget([pair("at-marca", "Samsung"), pair("at-modelo", "A02")]);
    const right = ServiceRules.foldedTarget([
      pair("at-modelo", "  a02 "),
      pair("at-marca", "SAMSÚNG"),
    ]);
    const other = ServiceRules.foldedTarget([pair("at-marca", "Samsung")]);

    expect(ServiceRules.targetSignature(left)).toBe(ServiceRules.targetSignature(right));
    expect(ServiceRules.targetSignature(left)).not.toBe(ServiceRules.targetSignature(other));
  });

  it("arma el equipo plegado con los mismos pares del objetivo", () => {
    const equipment = ServiceRules.equipmentOf([
      pair("at-marca", "  SAMSÚNG "),
      pair("at-modelo", "A02"),
    ]);

    expect(equipment.get("at-marca")).toBe("samsung");
    expect(equipment.get("at-modelo")).toBe("a02");
    expect(equipment.size).toBe(2);
  });

  it("cubre el equipo solo cuando todos los pares del objetivo coinciden", () => {
    const target = ServiceRules.foldedTarget([
      pair("at-marca", "Samsung"),
      pair("at-modelo", "A02"),
    ]);
    const equipment = ServiceRules.equipmentOf([
      pair("at-marca", "Samsung"),
      pair("at-modelo", "A02"),
      pair("at-color", "Negro"),
    ]);

    expect(ServiceRules.coversEquipment(target, equipment)).toBe(true);
    expect(ServiceRules.coversEquipment(target, new Map([["at-marca", "samsung"]]))).toBe(false);
    expect(
      ServiceRules.coversEquipment(
        target,
        new Map([
          ["at-marca", "samsung"],
          ["at-modelo", "a03"],
        ]),
      ),
    ).toBe(false);
    expect(ServiceRules.coversEquipment(new Map(), equipment)).toBe(true);
  });

  it("calcula el tiempo efectivo con la herencia de la variante al servicio", () => {
    const service = new Service({ id: "srv-1", name: "Cambio", estimatedTimeMin: 60 });
    const own = new ServiceVariant({
      id: "v-1",
      name: "Propio",
      target: [pair("at-marca", "Samsung")],
      estimatedTimeMin: 30,
    });
    const inherited = new ServiceVariant({
      id: "v-2",
      name: "Hereda",
      target: [pair("at-marca", "Apple")],
    });
    const withoutTime = new Service({ id: "srv-2", name: "Desbloqueo" });

    expect(ServiceRules.effectiveEstimatedTimeMin(service, own)).toBe(30);
    expect(ServiceRules.effectiveEstimatedTimeMin(service, inherited)).toBe(60);
    expect(ServiceRules.effectiveEstimatedTimeMin(service, null)).toBe(60);
    expect(ServiceRules.effectiveEstimatedTimeMin(withoutTime, null)).toBeNull();
  });
});
