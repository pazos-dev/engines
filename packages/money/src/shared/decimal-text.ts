/** Gramática única de los literales decimales exactos del kernel. */
export const DECIMAL_PATTERN = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;

export interface DecimalLiteralParts {
  readonly negative: boolean;
  readonly integerPart: string;
  readonly fractionPart: string;
}

export function splitDecimalLiteral(text: string): DecimalLiteralParts {
  const negative = text.startsWith("-");
  const [integerPart = "", fractionPart = ""] = (negative ? text.slice(1) : text).split(".");
  return { negative, integerPart, fractionPart };
}

/** Renderiza coeficiente y escala como literal decimal canónico, conservando la escala pedida. */
export function formatScaledDecimal(coefficient: bigint, scale: number): string {
  const negative = coefficient < 0n;
  const digits = (negative ? -coefficient : coefficient).toString();
  if (scale === 0) return negative ? `-${digits}` : digits;

  const padded = digits.padStart(scale + 1, "0");
  return `${negative ? "-" : ""}${padded.slice(0, -scale)}.${padded.slice(-scale)}`;
}
