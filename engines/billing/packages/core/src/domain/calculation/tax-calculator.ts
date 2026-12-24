import { Decimal } from "@pazos-dev/money";
import type { Currency, Money } from "@pazos-dev/money";

import { CommercialCalculationError } from "./errors.js";
import {
  addRational,
  lcm,
  moneyForRational,
  reduceRational,
  tenPow,
  type Rational,
} from "./rational.js";
import { CalculationRules } from "./rules.js";
import { assertConsistentDefinitions } from "./tax-validation.js";
import type {
  PreparedLineTaxData,
  TaxApplicationSnapshot,
  TaxApplicationStatus,
  TaxSummarySnapshot,
  ValidatedTaxApplication,
  ValidatedTaxDefinition,
} from "./types.js";
import type { RoundingPolicy } from "./value-objects/rounding-policy.js";

const ONE = Decimal.fromDecimal("1");

export interface LineTaxOutcome {
  readonly net: Money;
  readonly taxes: readonly TaxApplicationSnapshot[];
  readonly totalTax: Money;
}

export interface DocumentTaxOutcome {
  readonly lines: readonly LineTaxOutcome[];
  readonly summary: readonly TaxSummarySnapshot[];
}

interface TaxEntry {
  readonly lineIndex: number;
  readonly discounted: Money;
  readonly sumRates: Decimal;
}

interface TaxOptions {
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly policy: RoundingPolicy;
}

export function calculateDocumentTaxes(
  lines: readonly PreparedLineTaxData[],
  options: TaxOptions,
): DocumentTaxOutcome {
  assertConsistentDefinitions(lines);
  const lineOutcomes =
    options.policy.taxTiming === "per-line"
      ? perLineTaxes(lines, options)
      : perTaxTiming(lines, options);

  return {
    lines: lineOutcomes,
    summary: buildSummary(lineOutcomes),
  };
}

function perLineTaxes(
  lines: readonly PreparedLineTaxData[],
  options: TaxOptions,
): readonly LineTaxOutcome[] {
  const { currency, pricesIncludeTaxes, policy } = options;
  return lines.map((line) => {
    const sumRates = CalculationRules.sumRates(
      line.taxes
        .filter((application) => application.status === "taxed")
        .map((application) => application.definition.rate),
    );
    const rawAmounts = line.taxes.map((application) => {
      if (application.status !== "taxed") {
        return CalculationRules.zero(currency);
      }
      if (!pricesIncludeTaxes) {
        return CalculationRules.multiply(
          line.discounted,
          application.definition.rate,
          policy.mode,
          "tax amount",
        );
      }
      return moneyForRational(
        inclusiveFraction(line.discounted.minorUnits, application.definition.rate, sumRates),
        policy.mode,
        currency,
      );
    });
    const totalTax = sumMoney(rawAmounts, currency);
    const net = pricesIncludeTaxes ? inclusiveBase(line.discounted, totalTax) : line.discounted;
    const taxes = line.taxes.map((application, index) =>
      snapshotOf(application, net, rawAmounts[index] ?? CalculationRules.zero(currency)),
    );
    return { net, taxes, totalTax };
  });
}

function perTaxTiming(
  lines: readonly PreparedLineTaxData[],
  options: TaxOptions,
): readonly LineTaxOutcome[] {
  const { currency, pricesIncludeTaxes } = options;
  const allocated = lines.map(() => new Map<string, Money>());
  const seen = new Set<string>();

  for (const line of lines) {
    for (const application of line.taxes) {
      if (application.status !== "taxed") continue;
      const definition = application.definition;
      if (seen.has(definition.taxDefinitionId)) continue;
      seen.add(definition.taxDefinitionId);
      allocateDefinition(
        definition,
        collectEntries(lines, definition.taxDefinitionId),
        options,
        allocated,
      );
    }
  }

  return lines.map((line, lineIndex) => {
    const amounts = line.taxes.map(
      (application) =>
        allocated[lineIndex]?.get(application.definition.taxDefinitionId) ??
        CalculationRules.zero(currency),
    );
    const totalTax = sumMoney(amounts, currency);
    const net = pricesIncludeTaxes ? inclusiveBase(line.discounted, totalTax) : line.discounted;
    const taxes = line.taxes.map((application, index) =>
      snapshotOf(application, net, amounts[index] ?? CalculationRules.zero(currency)),
    );
    return { net, taxes, totalTax };
  });
}

function collectEntries(
  lines: readonly PreparedLineTaxData[],
  taxDefinitionId: string,
): readonly TaxEntry[] {
  const entries: TaxEntry[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (line === undefined) continue;
    const taxed = line.taxes.filter((application) => application.status === "taxed");
    if (!taxed.some((application) => application.definition.taxDefinitionId === taxDefinitionId)) {
      continue;
    }
    const sumRates = CalculationRules.sumRates(
      taxed.map((application) => application.definition.rate),
    );
    entries.push({ lineIndex, discounted: line.discounted, sumRates });
  }
  return entries;
}

function allocateDefinition(
  definition: ValidatedTaxDefinition,
  entries: readonly TaxEntry[],
  options: TaxOptions,
  allocated: readonly Map<string, Money>[],
): void {
  const { currency, pricesIncludeTaxes, policy } = options;
  const positive = entries.filter((entry) => entry.discounted.minorUnits > 0n);
  if (positive.length === 0) {
    return;
  }

  let totalTax: Money;
  let weights: bigint[];
  if (!pricesIncludeTaxes) {
    const totalBase = sumMoney(
      entries.map((entry) => entry.discounted),
      currency,
    );
    totalTax = CalculationRules.multiply(totalBase, definition.rate, policy.mode, "tax amount");
    weights = positive.map((entry) => entry.discounted.minorUnits);
  } else {
    const exact = positive
      .map((entry) =>
        inclusiveFraction(entry.discounted.minorUnits, definition.rate, entry.sumRates),
      )
      .reduce((sum, term) => addRational(sum, term), {
        numerator: 0n,
        denominator: 1n,
      } as Rational);
    totalTax = moneyForRational(exact, policy.mode, currency);
    weights = inclusiveBaseWeights(positive);
  }

  if (totalTax.minorUnits === 0n) {
    return;
  }
  const parts = totalTax.allocate(weights);
  positive.forEach((entry, index) => {
    const part = parts[index];
    if (part !== undefined) {
      allocated[entry.lineIndex]?.set(definition.taxDefinitionId, part);
    }
  });
}

function inclusiveBaseWeights(entries: readonly TaxEntry[]): bigint[] {
  const bases = entries.map((entry) => {
    const onePlus = ONE.add(entry.sumRates);
    return reduceRational(entry.discounted.minorUnits * tenPow(onePlus.scale), onePlus.coefficient);
  });
  const common = bases.reduce((current, base) => lcm(current, base.denominator), 1n);
  return bases.map((base) => base.numerator * (common / base.denominator));
}

function inclusiveFraction(amountMinor: bigint, rate: Decimal, sumRates: Decimal): Rational {
  if (amountMinor === 0n || rate.coefficient === 0n) {
    return { numerator: 0n, denominator: 1n };
  }
  const onePlus = ONE.add(sumRates);
  return reduceRational(
    amountMinor * rate.coefficient * tenPow(onePlus.scale),
    tenPow(rate.scale) * onePlus.coefficient,
  );
}

function inclusiveBase(discounted: Money, totalTax: Money): Money {
  const base = CalculationRules.subtract(discounted, totalTax);
  if (base.minorUnits < 0n) {
    throw CommercialCalculationError.inclusiveTaxExceeds(
      `${totalTax.minorUnits.toString()} exceeds ${discounted.minorUnits.toString()}`,
    );
  }
  return base;
}

function snapshotOf(
  application: ValidatedTaxApplication,
  base: Money,
  amount: Money,
): TaxApplicationSnapshot {
  const definition = application.definition;
  return Object.freeze({
    status: application.status,
    taxDefinitionId: definition.taxDefinitionId,
    code: definition.code,
    name: definition.name,
    rate: definition.rate,
    base,
    amount,
    purchaseTreatment: definition.purchaseTreatment,
  });
}

function sumMoney(values: readonly Money[], currency: Currency): Money {
  let sum = CalculationRules.zero(currency);
  for (const value of values) {
    sum = CalculationRules.add(sum, value);
  }
  return sum;
}

function buildSummary(lines: readonly LineTaxOutcome[]): readonly TaxSummarySnapshot[] {
  const grouped = new Map<
    string,
    {
      readonly status: TaxApplicationStatus;
      readonly definition: ValidatedTaxDefinition;
      base: Money;
      amount: Money;
    }
  >();

  for (const line of lines) {
    for (const snapshot of line.taxes) {
      const key = `${snapshot.taxDefinitionId}\u0000${snapshot.status}`;
      const known = grouped.get(key);
      const definition: ValidatedTaxDefinition = {
        taxDefinitionId: snapshot.taxDefinitionId,
        code: snapshot.code,
        name: snapshot.name,
        rate: snapshot.rate,
        purchaseTreatment: snapshot.purchaseTreatment,
      };
      if (known === undefined) {
        grouped.set(key, {
          status: snapshot.status,
          definition,
          base: snapshot.base,
          amount: snapshot.amount,
        });
      } else {
        known.base = CalculationRules.add(known.base, snapshot.base);
        known.amount = CalculationRules.add(known.amount, snapshot.amount);
      }
    }
  }

  return [...grouped.values()]
    .map((entry) =>
      Object.freeze({
        status: entry.status,
        taxDefinitionId: entry.definition.taxDefinitionId,
        code: entry.definition.code,
        name: entry.definition.name,
        rate: entry.definition.rate,
        purchaseTreatment: entry.definition.purchaseTreatment,
        base: entry.base,
        amount: entry.amount,
      }),
    )
    .toSorted((left, right) => {
      const byId = compareText(left.taxDefinitionId, right.taxDefinitionId);
      return byId !== 0 ? byId : compareText(left.status, right.status);
    });
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
