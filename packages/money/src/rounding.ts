import { describeValue } from "./describe-value.js";
import { invalidRoundingMode } from "./money-errors.js";
import { DEFAULT_ROUNDING_MODE } from "./rounding-mode.js";
import type { RoundingMode } from "./rounding-mode.js";

const ROUNDING_MODES: readonly RoundingMode[] = ["HALF_UP", "HALF_EVEN", "DOWN"];

export function requireRoundingMode(mode: RoundingMode | undefined): RoundingMode {
  if (mode === undefined) return DEFAULT_ROUNDING_MODE;
  if (!ROUNDING_MODES.includes(mode)) {
    throw invalidRoundingMode(
      `expected ${ROUNDING_MODES.join(", ")} or none, received ${describeValue(mode)}`,
    );
  }
  return mode;
}

/**
 * Rounds the exact fraction `numerator / denominator` (positive denominator) to a whole unit.
 * BigInt division truncates toward zero, so the rule is symmetric by construction: the magnitude is
 * rounded and the sign is preserved. On an exact tie, HALF_UP steps away from zero and HALF_EVEN steps
 * only when the truncated quotient is odd.
 */
export function roundQuotient(numerator: bigint, denominator: bigint, mode: RoundingMode): bigint {
  const quotient = numerator / denominator;
  if (mode === "DOWN") return quotient;

  const remainder = numerator % denominator;
  const magnitude = remainder < 0n ? -remainder : remainder;
  const doubled = 2n * magnitude;

  if (doubled < denominator) return quotient;
  if (doubled === denominator && mode === "HALF_EVEN" && quotient % 2n === 0n) return quotient;

  return numerator < 0n ? quotient - 1n : quotient + 1n;
}
