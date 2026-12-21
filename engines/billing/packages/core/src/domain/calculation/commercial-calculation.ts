import type { Currency, Money } from "@pazos-dev/money";

import { CommercialCalculationError } from "./errors.js";
import { CalculationRules } from "./rules.js";
import { calculateDocumentTaxes } from "./tax-calculator.js";
import { validateTaxApplications } from "./tax-validation.js";
import type {
  CalculatedLine,
  CalculationTotals,
  CommercialCalculationInput,
  CommercialLineInput,
  CommercialLineKind,
  TaxSummarySnapshot,
  ValidatedTaxApplication,
} from "./types.js";
import { PriceSnapshot } from "./value-objects/price-snapshot.js";
import { RoundingPolicy } from "./value-objects/rounding-policy.js";

const invalidLine = CommercialCalculationError.invalidLine;
const LINE_KINDS: readonly CommercialLineKind[] = [
  "product",
  "service",
  "manual-service",
  "charge",
];

interface PreparedLine {
  readonly lineId: string | null;
  readonly kind: CommercialLineKind;
  readonly quantity: CommercialLineInput["quantity"];
  readonly price: PriceSnapshot;
  readonly gross: Money;
  readonly lineDiscount: Money;
  readonly lineNet: Money;
  readonly taxes: readonly ValidatedTaxApplication[];
}

/** Resultado inmutable de calcular un documento comercial con lineas, descuentos e impuestos. */
export class CommercialCalculation {
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly roundingPolicy: RoundingPolicy;
  readonly lines: readonly CalculatedLine[];
  readonly totals: CalculationTotals;
  readonly taxSummary: readonly TaxSummarySnapshot[];

  private constructor(props: {
    readonly currency: Currency;
    readonly pricesIncludeTaxes: boolean;
    readonly roundingPolicy: RoundingPolicy;
    readonly lines: readonly CalculatedLine[];
    readonly totals: CalculationTotals;
    readonly taxSummary: readonly TaxSummarySnapshot[];
  }) {
    this.currency = props.currency;
    this.pricesIncludeTaxes = props.pricesIncludeTaxes;
    this.roundingPolicy = props.roundingPolicy;
    this.lines = props.lines;
    this.totals = props.totals;
    this.taxSummary = props.taxSummary;
    Object.freeze(this);
  }

  static calculate(input: CommercialCalculationInput): CommercialCalculation {
    if (typeof input !== "object" || input === null) {
      throw CommercialCalculationError.invalidInput("expected an input object");
    }
    const currency = CalculationRules.requireCurrency(input.currency);
    const pricesIncludeTaxes = parsePricesIncludeTaxes(input.pricesIncludeTaxes);
    const roundingPolicy =
      input.roundingPolicy === undefined
        ? RoundingPolicy.default()
        : requirePolicy(input.roundingPolicy);
    if (!Array.isArray(input.lines)) {
      throw CommercialCalculationError.invalidInput("lines must be an array");
    }
    if (input.lines.length === 0) {
      throw CommercialCalculationError.emptyLines();
    }

    const prepared = input.lines.map((line) => prepareLine(line, currency, roundingPolicy));
    const totalLineNet = sumMoney(
      prepared.map((line) => line.lineNet),
      currency,
    );
    const totalGlobalDiscount = CalculationRules.discount(
      input.globalDiscount,
      totalLineNet,
      currency,
      roundingPolicy.mode,
      "global discount",
    );
    const globalDiscounts = allocateGlobalDiscount(prepared, totalGlobalDiscount);
    const discountedLines = prepared.map((line, index) =>
      CalculationRules.subtract(
        line.lineNet,
        globalDiscounts[index] ?? CalculationRules.zero(currency),
      ),
    );

    const taxOutcome = calculateDocumentTaxes(
      prepared.map((line, index) => ({
        discounted: discountedLines[index] ?? CalculationRules.zero(currency),
        taxes: line.taxes,
      })),
      { currency, pricesIncludeTaxes, policy: roundingPolicy },
    );

    const calculatedLines = prepared.map((line, index) => {
      const discounted = discountedLines[index] ?? CalculationRules.zero(currency);
      const globalDiscount = globalDiscounts[index] ?? CalculationRules.zero(currency);
      const taxLine = taxOutcome.lines[index];
      if (taxLine === undefined) {
        throw CommercialCalculationError.invalidInput("missing tax result for line");
      }
      const taxes = Object.freeze([...taxLine.taxes]);
      const total = CalculationRules.add(taxLine.net, taxLine.totalTax);
      return Object.freeze({
        lineId: line.lineId,
        kind: line.kind,
        quantity: line.quantity,
        price: line.price,
        gross: line.gross,
        lineDiscount: line.lineDiscount,
        lineNet: line.lineNet,
        globalDiscount,
        discounted,
        net: taxLine.net,
        taxes,
        totalTax: taxLine.totalTax,
        total,
      });
    });

    return new CommercialCalculation({
      currency,
      pricesIncludeTaxes,
      roundingPolicy,
      lines: Object.freeze(calculatedLines),
      totals: buildTotals(calculatedLines, currency),
      taxSummary: Object.freeze([...taxOutcome.summary]),
    });
  }
}

function parsePricesIncludeTaxes(value: unknown): boolean {
  if (value === undefined) {
    return false;
  }
  if (typeof value !== "boolean") {
    throw CommercialCalculationError.invalidInput("pricesIncludeTaxes must be a boolean");
  }
  return value;
}

function requirePolicy(value: unknown): RoundingPolicy {
  if (!(value instanceof RoundingPolicy)) {
    throw CommercialCalculationError.invalidInput("roundingPolicy must be a RoundingPolicy");
  }
  return value;
}

function prepareLine(
  input: CommercialLineInput,
  currency: Currency,
  policy: RoundingPolicy,
): PreparedLine {
  if (typeof input !== "object" || input === null) {
    throw invalidLine("each line must be an object");
  }
  const lineId = CalculationRules.optionalText(input.lineId, "lineId", invalidLine);
  const kind = input.kind;
  if (!LINE_KINDS.includes(kind)) {
    throw invalidLine(`unsupported kind ${String(kind)}`);
  }
  const sellableId = CalculationRules.optionalText(input.sellableId, "sellableId", invalidLine);
  const description = CalculationRules.optionalText(input.description, "description", invalidLine);
  if ((kind === "product" || kind === "service") && sellableId === null) {
    throw invalidLine(`${kind} line requires a sellableId`);
  }
  if ((kind === "manual-service" || kind === "charge") && description === null) {
    throw invalidLine(`${kind} line requires a description`);
  }

  const stockAffecting = hasStockEffect(input.stockEffect, kind);
  const quantity = CalculationRules.quantity(input.quantity, stockAffecting);
  const price = PriceSnapshot.fromInput(input.unitPrice, currency, policy.mode);
  const gross = CalculationRules.multiply(price.applied, quantity, policy.mode, "gross amount");
  const lineDiscount = CalculationRules.discount(
    input.lineDiscount,
    gross,
    currency,
    policy.mode,
    "line discount",
  );
  const lineNet = CalculationRules.subtract(gross, lineDiscount);
  const taxes = validateTaxApplications(input.taxes);
  return { lineId, kind, quantity, price, gross, lineDiscount, lineNet, taxes };
}

function hasStockEffect(value: unknown, kind: CommercialLineKind): boolean {
  if (value === undefined || value === null) {
    return false;
  }
  if (kind !== "product") {
    throw invalidLine("only product lines can affect stock");
  }
  if (typeof value !== "object") {
    throw invalidLine("stockEffect must be an object");
  }
  const candidate = value as {
    readonly articleId?: unknown;
    readonly warehouseId?: unknown;
    readonly lotIds?: unknown;
  };
  CalculationRules.requireNonEmptyText(candidate.articleId, "articleId", invalidLine);
  CalculationRules.requireNonEmptyText(candidate.warehouseId, "warehouseId", invalidLine);
  if (candidate.lotIds !== undefined) {
    if (!Array.isArray(candidate.lotIds)) {
      throw invalidLine("lotIds must be an array");
    }
    for (const lotId of candidate.lotIds) {
      CalculationRules.requireNonEmptyText(lotId, "lotId", invalidLine);
    }
  }
  return true;
}

function allocateGlobalDiscount(
  lines: readonly PreparedLine[],
  totalDiscount: Money,
): readonly Money[] {
  const zeros = lines.map(() => CalculationRules.zero(totalDiscount.currency));
  if (totalDiscount.minorUnits === 0n) {
    return zeros;
  }
  const positiveIndices: number[] = [];
  const weights: bigint[] = [];
  lines.forEach((line, index) => {
    if (line.lineNet.minorUnits > 0n) {
      positiveIndices.push(index);
      weights.push(line.lineNet.minorUnits);
    }
  });
  const parts = totalDiscount.allocate(weights);
  const result = [...zeros];
  positiveIndices.forEach((lineIndex, partIndex) => {
    const part = parts[partIndex];
    if (part !== undefined) {
      result[lineIndex] = part;
    }
  });
  return result;
}

function sumMoney(values: readonly Money[], currency: Currency): Money {
  let sum = CalculationRules.zero(currency);
  for (const value of values) {
    sum = CalculationRules.add(sum, value);
  }
  return sum;
}

function buildTotals(lines: readonly CalculatedLine[], currency: Currency): CalculationTotals {
  const gross = sumMoney(
    lines.map((line) => line.gross),
    currency,
  );
  const lineDiscounts = sumMoney(
    lines.map((line) => line.lineDiscount),
    currency,
  );
  const lineNet = sumMoney(
    lines.map((line) => line.lineNet),
    currency,
  );
  const globalDiscount = sumMoney(
    lines.map((line) => line.globalDiscount),
    currency,
  );
  const discounted = sumMoney(
    lines.map((line) => line.discounted),
    currency,
  );
  const net = sumMoney(
    lines.map((line) => line.net),
    currency,
  );
  const taxes = sumMoney(
    lines.map((line) => line.totalTax),
    currency,
  );
  const total = CalculationRules.add(net, taxes);
  return Object.freeze({
    gross,
    lineDiscounts,
    lineNet,
    globalDiscount,
    discounted,
    net,
    taxes,
    total,
  });
}
