import { TextRules } from "../shared/rules/text.js";
import type { OutputRef } from "./dto.js";
import { OutputError } from "./errors.js";

export const DESTINATIONS = Object.freeze([
  "returned_repaired",
  "returned_unrepaired",
  "to_stock",
  "turned_into_parts",
  "scrap",
  "retained_sale",
  "retained_abandonment",
] as const);
export type Destination = (typeof DESTINATIONS)[number];

export class DestinationRules {
  private constructor() {}

  static require(value: unknown): Destination {
    if (!DESTINATIONS.includes(value as Destination)) throw OutputError.invalidDestination();
    return value as Destination;
  }

  static isReturned(kind: Destination): boolean {
    return kind === "returned_repaired" || kind === "returned_unrepaired";
  }

  /** Lo que se queda el taller: retenido por venta o abandono. */
  static isRetained(kind: Destination): boolean {
    return kind === "retained_sale" || kind === "retained_abandonment";
  }

  /** Devolver y retener suponen un cliente. */
  static needsCustomer(kind: Destination): boolean {
    return DestinationRules.isReturned(kind) || DestinationRules.isRetained(kind);
  }

  /** Lo que sigue en el taller con valor tiene que quedar como salida, que es lo encadenable. */
  static needsOutput(kind: Destination): boolean {
    return kind === "to_stock" || kind === "turned_into_parts" || DestinationRules.isRetained(kind);
  }
}

export function requireOutputRef(value: OutputRef): OutputRef {
  const invalid = () => OutputError.invalidOrigin();
  return Object.freeze({
    orderId: TextRules.requireText(value?.orderId, invalid),
    outputId: TextRules.requireText(value.outputId, invalid),
  });
}
