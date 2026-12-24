import type { Currency } from "@pazos-dev/money";

import { CommercialCalculation } from "../calculation/index.js";
import type { RoundingPolicy } from "../calculation/index.js";
import type { CommercialCalculationInput, DiscountInput } from "../calculation/index.js";
import type { PartySnapshot } from "../sales/index.js";
import { toCalculationLine } from "../sales/line.js";
import { PurchaseCostBreakdown } from "./cost-breakdown.js";
import { PurchaseError } from "./errors.js";
import { PurchaseRules } from "./rules.js";
import { PurchaseCostComponent } from "./value-objects/cost-component.js";
import type { PurchaseCostComponentInput } from "./value-objects/cost-component.js";
import { PurchaseLine } from "./value-objects/purchase-line.js";

export type PurchaseStatus = "draft" | "confirmed" | "closed" | "cancelled";

export interface PurchaseTerms {
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly roundingPolicy: RoundingPolicy;
  readonly globalDiscount: DiscountInput | null;
  readonly costComponents: readonly PurchaseCostComponentInput[];
  readonly lines: readonly PurchaseLine[];
}

export interface PurchaseProps {
  readonly id: string;
  readonly quoteId?: string | null | undefined;
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly roundingPolicy: RoundingPolicy;
  readonly globalDiscount?: DiscountInput | null | undefined;
  readonly costComponents?: readonly PurchaseCostComponentInput[] | undefined;
  readonly lines: readonly PurchaseLine[];
  readonly status?: PurchaseStatus | undefined;
  readonly revision?: number | undefined;
}

export interface PurchaseDownstreamEffects {
  readonly receipts: number;
  readonly invoices: number;
}

const STATUSES: readonly PurchaseStatus[] = ["draft", "confirmed", "closed", "cancelled"];
const NO_EFFECTS: PurchaseDownstreamEffects = Object.freeze({ receipts: 0, invoices: 0 });

/** Compra comercial independiente; confirmar congela condiciones, snapshots y desglose de costo. */
export class Purchase {
  readonly id: string;
  readonly quoteId: string | null;
  readonly status: PurchaseStatus;
  readonly revision: number;
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly roundingPolicy: RoundingPolicy;
  readonly globalDiscount: DiscountInput | null;
  readonly costComponents: readonly PurchaseCostComponent[];
  readonly lines: readonly PurchaseLine[];
  readonly calculation: CommercialCalculation;
  readonly costBreakdown: PurchaseCostBreakdown;

  constructor(props: PurchaseProps) {
    if (typeof props !== "object" || props === null) {
      throw PurchaseError.invalidId();
    }
    this.id = PurchaseRules.text(props.id, PurchaseError.invalidId);
    this.quoteId = normalizeQuoteId(props.quoteId);
    this.counterparty = PurchaseRules.party(props.counterparty, PurchaseError.invalidCounterparty);
    this.currency = PurchaseRules.currency(props.currency, PurchaseError.invalidCurrency);
    this.pricesIncludeTaxes = PurchaseRules.pricesIncludeTaxes(
      props.pricesIncludeTaxes,
      PurchaseError.invalidPricesIncludeTaxes,
    );
    this.roundingPolicy = PurchaseRules.roundingPolicy(
      props.roundingPolicy,
      PurchaseError.invalidRoundingPolicy,
    );
    this.globalDiscount = PurchaseRules.globalDiscount(
      props.globalDiscount,
      PurchaseError.invalidGlobalDiscount,
    );
    this.costComponents = normalizeCostComponents(props.costComponents);
    if (!Array.isArray(props.lines) || props.lines.length === 0) {
      throw PurchaseError.invalidLines("a purchase needs at least one line");
    }
    const lineIds = new Set<string>();
    for (const line of props.lines) {
      if (!(line instanceof PurchaseLine)) {
        throw PurchaseError.invalidLine("each line must be a PurchaseLine");
      }
      if (lineIds.has(line.lineId)) {
        throw PurchaseError.invalidLine(`duplicate line id ${line.lineId}`);
      }
      lineIds.add(line.lineId);
    }
    this.lines = Object.freeze([...props.lines]);
    const status = props.status ?? "draft";
    if (typeof status !== "string" || !STATUSES.includes(status)) {
      throw PurchaseError.invalidStatus();
    }
    this.status = status;
    this.revision = PurchaseRules.revision(props.revision ?? 1, PurchaseError.invalidRevision);

    const input: CommercialCalculationInput = {
      currency: this.currency,
      pricesIncludeTaxes: this.pricesIncludeTaxes,
      roundingPolicy: this.roundingPolicy,
      lines: this.lines.map(toCalculationLine),
      ...(this.globalDiscount === null ? {} : { globalDiscount: this.globalDiscount }),
    };
    this.calculation = CommercialCalculation.calculate(input);
    this.costBreakdown = PurchaseCostBreakdown.calculate(
      this.calculation,
      this.lines,
      this.costComponents,
    );
    Object.freeze(this);
  }

  update(expectedRevision: number, terms: PurchaseTerms): Purchase {
    this.requireRevision(expectedRevision);
    this.requireStatus(["draft"]);
    return new Purchase({
      id: this.id,
      quoteId: this.quoteId,
      counterparty: terms.counterparty,
      currency: terms.currency,
      pricesIncludeTaxes: terms.pricesIncludeTaxes,
      roundingPolicy: terms.roundingPolicy,
      globalDiscount: terms.globalDiscount,
      costComponents: terms.costComponents,
      lines: terms.lines,
      status: "draft",
      revision: this.revision + 1,
    });
  }

  confirm(expectedRevision: number, policy: RoundingPolicy): Purchase {
    this.requireRevision(expectedRevision);
    this.requireStatus(["draft"]);
    const resolved = PurchaseRules.roundingPolicy(policy, PurchaseError.invalidRoundingPolicy);
    return new Purchase({
      id: this.id,
      quoteId: this.quoteId,
      counterparty: this.counterparty,
      currency: this.currency,
      pricesIncludeTaxes: this.pricesIncludeTaxes,
      roundingPolicy: resolved,
      globalDiscount: this.globalDiscount,
      costComponents: this.costComponents,
      lines: this.lines,
      status: "confirmed",
      revision: this.revision + 1,
    });
  }

  close(expectedRevision: number): Purchase {
    this.requireRevision(expectedRevision);
    this.requireStatus(["confirmed"]);
    return this.transition("closed");
  }

  cancel(expectedRevision: number, effects: PurchaseDownstreamEffects = NO_EFFECTS): Purchase {
    this.requireRevision(expectedRevision);
    this.requireStatus(["draft", "confirmed"]);
    requireEffects(effects);
    if (effects.receipts > 0 || effects.invoices > 0) {
      throw PurchaseError.downstreamEffects(this.id);
    }
    return this.transition("cancelled");
  }

  private transition(status: PurchaseStatus): Purchase {
    return new Purchase({
      id: this.id,
      quoteId: this.quoteId,
      counterparty: this.counterparty,
      currency: this.currency,
      pricesIncludeTaxes: this.pricesIncludeTaxes,
      roundingPolicy: this.roundingPolicy,
      globalDiscount: this.globalDiscount,
      costComponents: this.costComponents,
      lines: this.lines,
      status,
      revision: this.revision + 1,
    });
  }

  private requireRevision(expected: number): void {
    if (!Number.isInteger(expected) || expected < 1 || expected !== this.revision) {
      throw PurchaseError.revisionConflict(this.id, expected);
    }
  }

  private requireStatus(allowed: readonly PurchaseStatus[]): void {
    if (!allowed.includes(this.status)) {
      throw PurchaseError.invalidState(this.id, allowed.join(" or "), this.status);
    }
  }
}

function normalizeQuoteId(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw PurchaseError.invalidQuoteId();
  }
  return value.trim();
}

function normalizeCostComponents(value: unknown): readonly PurchaseCostComponent[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    throw PurchaseError.invalidCostComponent("costComponents must be an array");
  }
  return Object.freeze(
    value.map((entry) =>
      entry instanceof PurchaseCostComponent ? entry : new PurchaseCostComponent(entry),
    ),
  );
}

function requireEffects(effects: PurchaseDownstreamEffects): void {
  if (typeof effects !== "object" || effects === null) {
    throw PurchaseError.invalidEffects();
  }
  for (const count of [effects.receipts, effects.invoices]) {
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
      throw PurchaseError.invalidEffects();
    }
  }
}
