import { Decimal } from "@pazos-dev/money";
import { TextRules } from "../shared/rules/text.js";
import type { MaterialQuantity } from "./dto.js";
import { MaterialError } from "./errors.js";

/**
 * `used` y `discarded` consumen. `returned` (el material volvio) y `rejected` (Inventory rechazo el
 * consumo: nunca ocurrio fisicamente) revierten un consumo registrado (R5, S36).
 */
export const MATERIAL_FACT_KINDS = Object.freeze([
  "used",
  "discarded",
  "returned",
  "rejected",
] as const);
export type MaterialFactKind = (typeof MATERIAL_FACT_KINDS)[number];

export class MaterialRules {
  private constructor() {}

  static isReversal(kind: MaterialFactKind): boolean {
    return kind === "returned" || kind === "rejected";
  }

  static requireQuantity(value: unknown, error: () => Error): Decimal {
    if (!(value instanceof Decimal) || value.coefficient <= 0n) throw error();
    return value;
  }

  static requirePlanned(materials: readonly MaterialQuantity[]): readonly MaterialQuantity[] {
    const invalid = () => MaterialError.invalidPlanned();
    if (!Array.isArray(materials)) throw invalid();
    // Array.from convierte los huecos en undefined, que map saltearia.
    const parsed = Array.from(materials as readonly MaterialQuantity[]).map((entry) =>
      Object.freeze({
        materialRef: TextRules.requireText(entry?.materialRef, invalid),
        quantity: MaterialRules.requireQuantity(entry.quantity, invalid),
        unit: TextRules.requireText(entry.unit, invalid),
      }),
    );
    if (new Set(parsed.map(materialKey)).size !== parsed.length) throw invalid();
    return Object.freeze(parsed);
  }

  /** Consumo neto tras el hecho, por material y unidad; no se convierten unidades. */
  static consume(
    consumption: readonly MaterialQuantity[],
    fact: MaterialQuantity & { readonly kind: MaterialFactKind },
  ): readonly MaterialQuantity[] {
    const { materialRef, unit, quantity, kind } = fact;
    const key = materialKey(fact);
    const current = consumption.find((entry) => materialKey(entry) === key);
    const before = current?.quantity ?? Decimal.fromDecimal("0");
    const net = MaterialRules.isReversal(kind) ? before.subtract(quantity) : before.add(quantity);
    if (net.coefficient < 0n) throw MaterialError.returnExceedsConsumption();
    return Object.freeze([
      ...consumption.filter((entry) => entry !== current),
      Object.freeze({ materialRef, unit, quantity: net }),
    ]);
  }
}

function materialKey({ materialRef, unit }: MaterialQuantity): string {
  return JSON.stringify([materialRef, unit]);
}
