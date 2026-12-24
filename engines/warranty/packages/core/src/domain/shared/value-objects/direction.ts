import { DirectionError } from "../errors/index.js";

/** Direcciones validas de una garantia, inmutables. */
export const DIRECTIONS = Object.freeze(["issued", "received"] as const);

/** Una garantia se otorga (issued) o se recibe (received), sin inferir equivalencia. */
export type Direction = (typeof DIRECTIONS)[number];

/** Reglas de validacion de la direccion de garantia. */
export class DirectionRules {
  private constructor() {}

  static isDirection(value: unknown): value is Direction {
    return value === "issued" || value === "received";
  }

  static parse(value: unknown): Direction {
    if (!DirectionRules.isDirection(value)) {
      throw DirectionError.invalid();
    }
    return value;
  }
}
