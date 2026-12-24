import type { Currency } from "@pazos-dev/money";

import { CommercialCalculation } from "../calculation/index.js";
import type { RoundingPolicy } from "../calculation/index.js";
import type { CommercialCalculationInput, DiscountInput } from "../calculation/index.js";
import { SaleError } from "./errors.js";
import { toCalculationLine } from "./line.js";
import { SalesRules } from "./rules.js";
import type { PartySnapshot } from "./value-objects/party-snapshot.js";
import { SaleLine } from "./value-objects/sale-line.js";

export type SaleStatus = "draft" | "confirmed" | "closed" | "cancelled";

export interface SaleTerms {
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly roundingPolicy: RoundingPolicy;
  readonly globalDiscount: DiscountInput | null;
  readonly lines: readonly SaleLine[];
}

export interface SaleProps {
  readonly id: string;
  readonly quoteId?: string | null | undefined;
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly roundingPolicy: RoundingPolicy;
  readonly globalDiscount?: DiscountInput | null | undefined;
  readonly lines: readonly SaleLine[];
  readonly status?: SaleStatus | undefined;
  readonly revision?: number | undefined;
}

export interface SaleDownstreamEffects {
  readonly invoices: number;
  readonly deliveries: number;
}

const STATUSES: readonly SaleStatus[] = ["draft", "confirmed", "closed", "cancelled"];
const NO_EFFECTS: SaleDownstreamEffects = Object.freeze({ invoices: 0, deliveries: 0 });

/** Venta comercial independiente; su confirmacion congela condiciones y snapshots. */
export class Sale {
  readonly id: string;
  readonly quoteId: string | null;
  readonly status: SaleStatus;
  readonly revision: number;
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly roundingPolicy: RoundingPolicy;
  readonly globalDiscount: DiscountInput | null;
  readonly lines: readonly SaleLine[];
  readonly calculation: CommercialCalculation;

  constructor(props: SaleProps) {
    if (typeof props !== "object" || props === null) {
      throw SaleError.invalidId();
    }
    this.id = SalesRules.text(props.id, SaleError.invalidId);
    this.quoteId = normalizeQuoteId(props.quoteId);
    this.counterparty = SalesRules.party(props.counterparty, SaleError.invalidCounterparty);
    this.currency = SalesRules.currency(props.currency, SaleError.invalidCurrency);
    this.pricesIncludeTaxes = SalesRules.pricesIncludeTaxes(
      props.pricesIncludeTaxes,
      SaleError.invalidPricesIncludeTaxes,
    );
    this.roundingPolicy = SalesRules.roundingPolicy(
      props.roundingPolicy,
      SaleError.invalidRoundingPolicy,
    );
    this.globalDiscount = SalesRules.globalDiscount(
      props.globalDiscount,
      SaleError.invalidGlobalDiscount,
    );
    if (!Array.isArray(props.lines) || props.lines.length === 0) {
      throw SaleError.invalidLines("a sale needs at least one line");
    }
    const lineIds = new Set<string>();
    for (const line of props.lines) {
      if (!(line instanceof SaleLine)) {
        throw SaleError.invalidLine("each line must be a SaleLine");
      }
      if (lineIds.has(line.lineId)) {
        throw SaleError.invalidLine(`duplicate line id ${line.lineId}`);
      }
      lineIds.add(line.lineId);
    }
    this.lines = Object.freeze([...props.lines]);
    const status = props.status ?? "draft";
    if (typeof status !== "string" || !STATUSES.includes(status)) {
      throw SaleError.invalidStatus();
    }
    this.status = status;
    this.revision = SalesRules.revision(props.revision ?? 1, SaleError.invalidRevision);

    const input: CommercialCalculationInput = {
      currency: this.currency,
      pricesIncludeTaxes: this.pricesIncludeTaxes,
      roundingPolicy: this.roundingPolicy,
      lines: this.lines.map(toCalculationLine),
      ...(this.globalDiscount === null ? {} : { globalDiscount: this.globalDiscount }),
    };
    this.calculation = CommercialCalculation.calculate(input);
    Object.freeze(this);
  }

  update(expectedRevision: number, terms: SaleTerms): Sale {
    this.requireRevision(expectedRevision);
    this.requireStatus(["draft"]);
    return new Sale({
      id: this.id,
      quoteId: this.quoteId,
      counterparty: terms.counterparty,
      currency: terms.currency,
      pricesIncludeTaxes: terms.pricesIncludeTaxes,
      roundingPolicy: terms.roundingPolicy,
      globalDiscount: terms.globalDiscount,
      lines: terms.lines,
      status: "draft",
      revision: this.revision + 1,
    });
  }

  confirm(expectedRevision: number, policy: RoundingPolicy): Sale {
    this.requireRevision(expectedRevision);
    this.requireStatus(["draft"]);
    const resolved = SalesRules.roundingPolicy(policy, SaleError.invalidRoundingPolicy);
    return new Sale({
      id: this.id,
      quoteId: this.quoteId,
      counterparty: this.counterparty,
      currency: this.currency,
      pricesIncludeTaxes: this.pricesIncludeTaxes,
      roundingPolicy: resolved,
      globalDiscount: this.globalDiscount,
      lines: this.lines,
      status: "confirmed",
      revision: this.revision + 1,
    });
  }

  close(expectedRevision: number): Sale {
    this.requireRevision(expectedRevision);
    this.requireStatus(["confirmed"]);
    return this.transition("closed");
  }

  cancel(expectedRevision: number, effects: SaleDownstreamEffects = NO_EFFECTS): Sale {
    this.requireRevision(expectedRevision);
    this.requireStatus(["draft", "confirmed"]);
    requireEffects(effects);
    if (effects.invoices > 0 || effects.deliveries > 0) {
      throw SaleError.downstreamEffects(this.id);
    }
    return this.transition("cancelled");
  }

  private transition(status: SaleStatus): Sale {
    return new Sale({
      id: this.id,
      quoteId: this.quoteId,
      counterparty: this.counterparty,
      currency: this.currency,
      pricesIncludeTaxes: this.pricesIncludeTaxes,
      roundingPolicy: this.roundingPolicy,
      globalDiscount: this.globalDiscount,
      lines: this.lines,
      status,
      revision: this.revision + 1,
    });
  }

  private requireRevision(expected: number): void {
    if (!Number.isInteger(expected) || expected < 1 || expected !== this.revision) {
      throw SaleError.revisionConflict(this.id, expected);
    }
  }

  private requireStatus(allowed: readonly SaleStatus[]): void {
    if (!allowed.includes(this.status)) {
      throw SaleError.invalidState(this.id, allowed.join(" or "), this.status);
    }
  }
}

function normalizeQuoteId(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw SaleError.invalidQuoteId();
  }
  return value.trim();
}

function requireEffects(effects: SaleDownstreamEffects): void {
  if (typeof effects !== "object" || effects === null) {
    throw SaleError.invalidEffects();
  }
  for (const count of [effects.invoices, effects.deliveries]) {
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
      throw SaleError.invalidEffects();
    }
  }
}
