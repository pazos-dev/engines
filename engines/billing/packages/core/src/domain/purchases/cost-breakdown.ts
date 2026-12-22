import { Money } from "@pazos-dev/money";
import type { Currency } from "@pazos-dev/money";

import type { CommercialCalculation } from "../calculation/index.js";
import { PurchaseError } from "./errors.js";
import type { PurchaseLine } from "./value-objects/purchase-line.js";
import type { PurchaseCostComponent } from "./value-objects/cost-component.js";

const PG_BIGINT_MIN = -9_223_372_036_854_775_808n;
const PG_BIGINT_MAX = 9_223_372_036_854_775_807n;

export interface PurchaseLineCost {
  readonly lineId: string;
  readonly net: Money;
  readonly recoverableTaxes: Money;
  readonly nonRecoverableTaxes: Money;
  readonly costComponents: Money;
  readonly cost: Money;
}

export interface PurchaseCostTotals {
  readonly net: Money;
  readonly recoverableTaxes: Money;
  readonly nonRecoverableTaxes: Money;
  readonly costComponents: Money;
  readonly cost: Money;
}

export interface PurchaseCostBreakdownProps {
  readonly lines: readonly PurchaseLineCost[];
  readonly totals: PurchaseCostTotals;
}

/** Desglose exacto del costo informado de compra: neto mas impuestos no recuperables y componentes. */
export class PurchaseCostBreakdown {
  readonly lines: readonly PurchaseLineCost[];
  readonly totals: PurchaseCostTotals;

  private constructor(props: PurchaseCostBreakdownProps) {
    this.lines = props.lines;
    this.totals = props.totals;
    Object.freeze(this);
  }

  static calculate(
    calculation: CommercialCalculation,
    lines: readonly PurchaseLine[],
    components: readonly PurchaseCostComponent[],
  ): PurchaseCostBreakdown {
    if (lines.length !== calculation.lines.length) {
      throw new Error("invariant: purchase lines and calculation lines must align");
    }
    const currency = calculation.currency;
    for (const component of components) {
      if (!component.amount.currency.equals(currency)) {
        throw PurchaseError.invalidCostComponent(
          `component amount must use document currency ${currency.code}`,
        );
      }
    }
    const lineComponents = lines.map(() => zero(currency));
    for (const component of components) {
      allocateComponent(component, calculation, lines, lineComponents);
    }

    const costs: PurchaseLineCost[] = lines.map((line, index) => {
      const calcLine = calculation.lines[index];
      if (calcLine === undefined) {
        throw new Error("invariant: purchase line calculation is missing");
      }
      let recoverable = zero(currency);
      let nonRecoverable = zero(currency);
      for (const tax of calcLine.taxes) {
        if (tax.purchaseTreatment === "credit") {
          recoverable = add(recoverable, tax.amount);
        } else {
          nonRecoverable = add(nonRecoverable, tax.amount);
        }
      }
      const assigned = lineComponents[index] ?? zero(currency);
      const cost = add(add(calcLine.net, nonRecoverable), assigned);
      return Object.freeze({
        lineId: line.lineId,
        net: calcLine.net,
        recoverableTaxes: recoverable,
        nonRecoverableTaxes: nonRecoverable,
        costComponents: assigned,
        cost,
      });
    });

    const totals = Object.freeze({
      net: sum(
        costs.map((line) => line.net),
        currency,
      ),
      recoverableTaxes: sum(
        costs.map((line) => line.recoverableTaxes),
        currency,
      ),
      nonRecoverableTaxes: sum(
        costs.map((line) => line.nonRecoverableTaxes),
        currency,
      ),
      costComponents: sum(
        costs.map((line) => line.costComponents),
        currency,
      ),
      cost: sum(
        costs.map((line) => line.cost),
        currency,
      ),
    });
    return new PurchaseCostBreakdown({
      lines: Object.freeze(costs),
      totals,
    });
  }
}

function allocateComponent(
  component: PurchaseCostComponent,
  calculation: CommercialCalculation,
  lines: readonly PurchaseLine[],
  lineComponents: Money[],
): void {
  if (component.lineId !== null) {
    const index = lines.findIndex((line) => line.lineId === component.lineId);
    if (index < 0) {
      throw PurchaseError.invalidCostComponent(
        `lineId ${component.lineId} does not match any purchase line`,
      );
    }
    const target = lines[index];
    if (target === undefined) {
      throw new Error("invariant: purchase line target is missing");
    }
    if (target.kind === "charge") {
      throw PurchaseError.duplicateCostCharge(target.lineId);
    }
    const current = lineComponents[index] ?? zero(calculation.currency);
    lineComponents[index] = add(current, component.amount);
    return;
  }

  const duplicate = lines.find(
    (line) => line.kind === "charge" && line.chargeKind === component.kind,
  );
  if (duplicate !== undefined) {
    throw PurchaseError.duplicateCostCharge(duplicate.lineId);
  }
  if (component.amount.minorUnits === 0n) {
    return;
  }
  const indices: number[] = [];
  const weights: bigint[] = [];
  lines.forEach((line, index) => {
    if (line.kind === "charge") return;
    const calcLine = calculation.lines[index];
    if (calcLine === undefined) {
      throw new Error("invariant: purchase line calculation is missing");
    }
    if (calcLine.discounted.minorUnits <= 0n) return;
    indices.push(index);
    weights.push(calcLine.discounted.minorUnits);
  });
  if (indices.length === 0) {
    throw PurchaseError.invalidCostComponent(
      `component ${component.kind} cannot be allocated without eligible lines`,
    );
  }
  const parts = component.amount.allocate(weights);
  indices.forEach((lineIndex, partIndex) => {
    const part = parts[partIndex];
    if (part === undefined) return;
    const current = lineComponents[lineIndex] ?? zero(calculation.currency);
    lineComponents[lineIndex] = add(current, part);
  });
}

function zero(currency: Currency): Money {
  return moneyMinor(0n, currency);
}

function add(left: Money, right: Money): Money {
  return moneyMinor(left.minorUnits + right.minorUnits, left.currency);
}

function sum(values: readonly Money[], currency: Currency): Money {
  let total = zero(currency);
  for (const value of values) {
    total = add(total, value);
  }
  return total;
}

function moneyMinor(minorUnits: bigint, currency: Currency): Money {
  if (minorUnits < PG_BIGINT_MIN || minorUnits > PG_BIGINT_MAX) {
    throw PurchaseError.invalidCostComponent(
      `cost amount ${minorUnits.toString()} exceeds the BIGINT range`,
    );
  }
  return Money.fromMinorUnits(minorUnits, currency);
}
