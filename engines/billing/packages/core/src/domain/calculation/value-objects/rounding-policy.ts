import type { RoundingMode } from "@pazos-dev/money";

import { CommercialCalculationError } from "../errors.js";

export type TaxTiming = "per-line" | "per-tax";

export interface RoundingPolicyProps {
  readonly mode?: RoundingMode | undefined;
  readonly taxTiming?: TaxTiming | undefined;
}

const MODES: readonly RoundingMode[] = ["HALF_UP", "HALF_EVEN", "DOWN"];
const TIMINGS: readonly TaxTiming[] = ["per-line", "per-tax"];

/** Politica de redondeo congelada en el documento: modo y momento del impuesto. */
export class RoundingPolicy {
  readonly mode: RoundingMode;
  readonly taxTiming: TaxTiming;

  constructor(props: RoundingPolicyProps = {}) {
    if (typeof props !== "object" || props === null) {
      throw CommercialCalculationError.invalidRoundingPolicy("expected a rounding policy object");
    }

    const mode = props.mode === undefined ? "HALF_UP" : props.mode;
    if (!MODES.includes(mode)) {
      throw CommercialCalculationError.invalidRoundingPolicy(`unsupported mode ${String(mode)}`);
    }
    const taxTiming = props.taxTiming === undefined ? "per-line" : props.taxTiming;
    if (!TIMINGS.includes(taxTiming)) {
      throw CommercialCalculationError.invalidRoundingPolicy(
        `unsupported taxTiming ${String(taxTiming)}`,
      );
    }

    this.mode = mode;
    this.taxTiming = taxTiming;
    Object.freeze(this);
  }

  static default(): RoundingPolicy {
    return new RoundingPolicy();
  }

  equals(other: RoundingPolicy): boolean {
    return (
      other instanceof RoundingPolicy &&
      this.mode === other.mode &&
      this.taxTiming === other.taxTiming
    );
  }
}
