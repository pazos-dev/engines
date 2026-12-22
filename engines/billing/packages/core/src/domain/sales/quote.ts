import type { Currency } from "@pazos-dev/money";

import { CommercialCalculation } from "../calculation/index.js";
import type { RoundingPolicy } from "../calculation/index.js";
import type { CommercialCalculationInput, DiscountInput } from "../calculation/index.js";
import { QuoteError } from "./errors.js";
import { toCalculationLine } from "./line.js";
import { SalesRules } from "./rules.js";
import type { PartySnapshot } from "./value-objects/party-snapshot.js";
import { QuoteLine } from "./value-objects/quote-line.js";

export type QuoteDirection = "sale" | "purchase";
export type QuoteStatus = "draft" | "sent" | "accepted" | "rejected" | "expired" | "cancelled";

export interface QuoteTerms {
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly validUntil: Date | null;
  readonly roundingPolicy: RoundingPolicy;
  readonly globalDiscount: DiscountInput | null;
  readonly lines: readonly QuoteLine[];
}

export interface QuoteProps {
  readonly id: string;
  readonly direction: QuoteDirection;
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly validUntil?: Date | null | undefined;
  readonly roundingPolicy: RoundingPolicy;
  readonly globalDiscount?: DiscountInput | null | undefined;
  readonly lines: readonly QuoteLine[];
  readonly status?: QuoteStatus | undefined;
  readonly revision?: number | undefined;
}

const DIRECTIONS: readonly QuoteDirection[] = ["sale", "purchase"];
const STATUSES: readonly QuoteStatus[] = [
  "draft",
  "sent",
  "accepted",
  "rejected",
  "expired",
  "cancelled",
];

/** Presupuesto comercial independiente con revision optimista y propuesta congelada al enviar. */
export class Quote {
  readonly id: string;
  readonly direction: QuoteDirection;
  readonly status: QuoteStatus;
  readonly revision: number;
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly validUntil: Date | null;
  readonly roundingPolicy: RoundingPolicy;
  readonly globalDiscount: DiscountInput | null;
  readonly lines: readonly QuoteLine[];
  readonly calculation: CommercialCalculation;

  constructor(props: QuoteProps) {
    if (typeof props !== "object" || props === null) {
      throw QuoteError.invalidId();
    }
    this.id = SalesRules.text(props.id, QuoteError.invalidId);
    if (
      typeof props.direction !== "string" ||
      !DIRECTIONS.includes(props.direction as QuoteDirection)
    ) {
      throw QuoteError.invalidDirection();
    }
    this.direction = props.direction;
    this.counterparty = SalesRules.party(props.counterparty, QuoteError.invalidCounterparty);
    this.currency = SalesRules.currency(props.currency, QuoteError.invalidCurrency);
    this.pricesIncludeTaxes = SalesRules.pricesIncludeTaxes(
      props.pricesIncludeTaxes,
      QuoteError.invalidPricesIncludeTaxes,
    );
    this.validUntil = SalesRules.validity(props.validUntil, QuoteError.invalidValidity);
    this.roundingPolicy = SalesRules.roundingPolicy(
      props.roundingPolicy,
      QuoteError.invalidRoundingPolicy,
    );
    this.globalDiscount = SalesRules.globalDiscount(
      props.globalDiscount,
      QuoteError.invalidGlobalDiscount,
    );
    if (!Array.isArray(props.lines) || props.lines.length === 0) {
      throw QuoteError.invalidLines("a quote needs at least one line");
    }
    const lineIds = new Set<string>();
    for (const line of props.lines) {
      if (!(line instanceof QuoteLine)) {
        throw QuoteError.invalidLine("each line must be a QuoteLine");
      }
      if (lineIds.has(line.lineId)) {
        throw QuoteError.invalidLine(`duplicate line id ${line.lineId}`);
      }
      lineIds.add(line.lineId);
    }
    this.lines = Object.freeze([...props.lines]);
    const status = props.status ?? "draft";
    if (typeof status !== "string" || !STATUSES.includes(status)) {
      throw QuoteError.invalidStatus();
    }
    this.status = status;
    this.revision = SalesRules.revision(props.revision ?? 1, QuoteError.invalidRevision);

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

  update(expectedRevision: number, terms: QuoteTerms): Quote {
    this.requireRevision(expectedRevision);
    this.requireStatus(["draft"]);
    return new Quote({
      id: this.id,
      direction: this.direction,
      counterparty: terms.counterparty,
      currency: terms.currency,
      pricesIncludeTaxes: terms.pricesIncludeTaxes,
      validUntil: terms.validUntil,
      roundingPolicy: terms.roundingPolicy,
      globalDiscount: terms.globalDiscount,
      lines: terms.lines,
      status: "draft",
      revision: this.revision + 1,
    });
  }

  send(expectedRevision: number): Quote {
    this.requireRevision(expectedRevision);
    this.requireStatus(["draft"]);
    return this.transition("sent");
  }

  accept(expectedRevision: number, now: Date): Quote {
    this.requireRevision(expectedRevision);
    this.requireStatus(["sent"]);
    const instant = requireInstant(now);
    if (this.validUntil !== null && this.validUntil.getTime() <= instant.getTime()) {
      throw QuoteError.expired(this.id);
    }
    return this.transition("accepted");
  }

  reject(expectedRevision: number): Quote {
    this.requireRevision(expectedRevision);
    this.requireStatus(["sent"]);
    return this.transition("rejected");
  }

  markExpired(expectedRevision: number, now: Date): Quote {
    this.requireRevision(expectedRevision);
    this.requireStatus(["sent"]);
    const instant = requireInstant(now);
    if (this.validUntil === null || instant.getTime() < this.validUntil.getTime()) {
      throw QuoteError.notExpired(this.id);
    }
    return this.transition("expired");
  }

  cancel(expectedRevision: number): Quote {
    this.requireRevision(expectedRevision);
    this.requireStatus(["draft", "sent"]);
    return this.transition("cancelled");
  }

  revise(expectedRevision: number): Quote {
    this.requireRevision(expectedRevision);
    this.requireStatus(["sent", "rejected", "expired"]);
    return new Quote({
      id: this.id,
      direction: this.direction,
      counterparty: this.counterparty,
      currency: this.currency,
      pricesIncludeTaxes: this.pricesIncludeTaxes,
      validUntil: this.validUntil,
      roundingPolicy: this.roundingPolicy,
      globalDiscount: this.globalDiscount,
      lines: this.lines,
      status: "draft",
      revision: this.revision + 1,
    });
  }

  private transition(status: QuoteStatus): Quote {
    return new Quote({
      id: this.id,
      direction: this.direction,
      counterparty: this.counterparty,
      currency: this.currency,
      pricesIncludeTaxes: this.pricesIncludeTaxes,
      validUntil: this.validUntil,
      roundingPolicy: this.roundingPolicy,
      globalDiscount: this.globalDiscount,
      lines: this.lines,
      status,
      revision: this.revision + 1,
    });
  }

  private requireRevision(expected: number): void {
    if (!Number.isInteger(expected) || expected < 1 || expected !== this.revision) {
      throw QuoteError.revisionConflict(this.id, expected);
    }
  }

  private requireStatus(allowed: readonly QuoteStatus[]): void {
    if (!allowed.includes(this.status)) {
      throw QuoteError.invalidState(this.id, allowed.join(" or "), this.status);
    }
  }
}

function requireInstant(value: unknown): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw QuoteError.invalidTime();
  }
  return new Date(value.getTime());
}
