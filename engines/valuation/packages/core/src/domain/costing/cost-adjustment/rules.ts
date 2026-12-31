import { ClosedPeriod, ClosedPeriodError } from "../closed-period/index.js";
import { CostAdjustment } from "./cost-adjustment.js";
import { CostAdjustmentError } from "./errors.js";

/** Reglas puras del ajuste de costo frente a periodos cerrados (DV4). */
export class CostAdjustmentRules {
  private constructor() {}

  static assertAdjustmentAllowed(
    adjustment: CostAdjustment,
    closedPeriods: readonly ClosedPeriod[],
  ): void {
    if (!(adjustment instanceof CostAdjustment)) {
      throw CostAdjustmentError.invalidAdjustment();
    }
    if (!Array.isArray(closedPeriods)) {
      throw ClosedPeriodError.invalidList();
    }
    for (const period of closedPeriods) {
      if (!(period instanceof ClosedPeriod)) {
        throw ClosedPeriodError.invalidList();
      }
      if (period.contains(adjustment.occurredAt)) {
        throw ClosedPeriodError.adjustmentInClosedPeriod();
      }
    }
  }
}
