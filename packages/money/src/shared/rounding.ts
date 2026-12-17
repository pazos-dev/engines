import { describeValue } from "./describe-value.js";
import { MoneyError } from "../errors/index.js";

/** Cómo pierde la fracción de unidad menor que no puede representar un cociente exacto. */
export type RoundingMode = "HALF_UP" | "HALF_EVEN" | "DOWN";

/** Modo que se aplica cuando una operación no declara uno. */
export const DEFAULT_ROUNDING_MODE: RoundingMode = "HALF_UP";

const ROUNDING_MODES: readonly RoundingMode[] = ["HALF_UP", "HALF_EVEN", "DOWN"];

export class RoundingRules {
  private constructor() {}

  static mode(mode: RoundingMode | undefined): RoundingMode {
    if (mode === undefined) return DEFAULT_ROUNDING_MODE;
    if (!ROUNDING_MODES.includes(mode)) {
      throw MoneyError.invalidRoundingMode(
        `expected ${ROUNDING_MODES.join(", ")} or none, received ${describeValue(mode)}`,
      );
    }
    return mode;
  }

  /**
   * Redondea la fracción exacta `numerator / denominator` (denominador positivo) a una unidad entera.
   * La división BigInt trunca hacia cero, así que la regla es simétrica por construcción: se redondea
   * la magnitud y se conserva el signo. En empate exacto, HALF_UP se aleja del cero y HALF_EVEN solo
   * se mueve si el cociente truncado es impar.
   */
  static quotient(numerator: bigint, denominator: bigint, mode: RoundingMode): bigint {
    const quotient = numerator / denominator;
    if (mode === "DOWN") return quotient;

    const remainder = numerator % denominator;
    const magnitude = remainder < 0n ? -remainder : remainder;
    const doubled = 2n * magnitude;

    if (doubled < denominator) return quotient;
    if (doubled === denominator && mode === "HALF_EVEN" && quotient % 2n === 0n) return quotient;

    return numerator < 0n ? quotient - 1n : quotient + 1n;
  }
}
