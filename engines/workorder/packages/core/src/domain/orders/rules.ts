import type { HoldPeriod, LineStatus } from "../lines/index.js";

export const ORDER_TYPES = Object.freeze(["customer", "internal"] as const);
export type OrderType = (typeof ORDER_TYPES)[number];

export const TECHNICAL_STATUSES = Object.freeze([
  "open",
  "in_progress",
  "on_hold",
  "done",
  "cancelled",
] as const);
export type TechnicalStatus = (typeof TECHNICAL_STATUSES)[number];

export class OrderRules {
  private constructor() {}

  /** Tiempo hasta `until` con al menos una linea en espera: los solapamientos cuentan una vez. */
  static waitedOnHoldMs(holds: readonly HoldPeriod[], until: number): number {
    let total = 0;
    let counted = -Infinity;
    for (const { from, to } of holds.toSorted((left, right) => left.from - right.from)) {
      const start = Math.max(from, counted);
      const end = Math.min(to ?? until, until);
      if (end > start) {
        total += end - start;
        counted = end;
      }
    }
    return total;
  }

  /** Finalizacion tecnica derivada de las lineas, con la precedencia exacta de R1. */
  static deriveTechnicalStatus(statuses: readonly LineStatus[]): TechnicalStatus {
    if (statuses.length === 0) return "open";
    const active = statuses.filter((status) => status !== "cancelled");
    if (active.length === 0) return "cancelled";
    if (active.every((status) => status === "done")) return "done";
    if (active.includes("in_progress")) return "in_progress";
    if (active.includes("on_hold")) return "on_hold";
    return active.includes("done") ? "in_progress" : "open";
  }
}
