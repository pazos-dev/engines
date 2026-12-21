import { ExchangeRate } from "@pazos-dev/money";
import type { Currency, Money, RoundingMode } from "@pazos-dev/money";

import type { ValidityWindow } from "../../shared/index.js";
import { CommercialCalculationError } from "../errors.js";
import { CalculationRules } from "../rules.js";

export interface PriceOverrideTrace {
  readonly source: string;
  readonly referencePrice: Money | null;
  readonly actorId: string;
  readonly reason: string;
}

export interface PriceConversionInput {
  readonly exchangeRate: ExchangeRate;
  readonly source: string;
  readonly validity: ValidityWindow;
}

export type LinePriceInput =
  | {
      readonly kind: "reference";
      readonly source: "list" | "offer";
      readonly referenceId?: string | undefined;
      readonly validity?: ValidityWindow | undefined;
      readonly amount: Money;
      readonly override?: PriceOverrideTrace | null | undefined;
      readonly conversion?: PriceConversionInput | undefined;
    }
  | {
      readonly kind: "manual";
      readonly amount: Money;
      readonly override: PriceOverrideTrace;
      readonly conversion?: PriceConversionInput | undefined;
    };

export interface PriceReferenceSnapshot {
  readonly source: "list" | "offer";
  readonly referenceId: string | null;
  readonly validity: ValidityWindow | null;
}

export interface PriceConversionSnapshot {
  readonly exchangeRate: ExchangeRate;
  readonly source: string;
  readonly validity: ValidityWindow;
}

export interface PriceSnapshotProps {
  readonly applied: Money;
  readonly sourceAmount: Money;
  readonly kind: "reference" | "manual";
  readonly reference: PriceReferenceSnapshot | null;
  readonly override: PriceOverrideTrace | null;
  readonly conversion: PriceConversionSnapshot | null;
}

const invalidPrice = CommercialCalculationError.invalidPrice;

/** Snapshot inmutable del precio aplicado y de su procedencia, override y conversion. */
export class PriceSnapshot {
  readonly applied: Money;
  readonly sourceAmount: Money;
  readonly kind: "reference" | "manual";
  readonly reference: PriceReferenceSnapshot | null;
  readonly override: PriceOverrideTrace | null;
  readonly conversion: PriceConversionSnapshot | null;

  constructor(props: PriceSnapshotProps) {
    const applied = CalculationRules.requireMoney(props.applied, "applied price", invalidPrice, {
      nonNegative: true,
    });
    const sourceAmount = CalculationRules.requireMoney(
      props.sourceAmount,
      "source price",
      invalidPrice,
      { nonNegative: true },
    );
    if (props.kind !== "reference" && props.kind !== "manual") {
      throw invalidPrice("kind must be reference or manual");
    }

    const reference = normalizeReference(props.reference);
    const override = parseOverride(props.override, false);
    const conversion = parseConversion(props.conversion);

    if (props.kind === "reference" && reference === null) {
      throw invalidPrice("reference price requires its reference source");
    }
    if (props.kind === "manual" && override === null) {
      throw invalidPrice("manual price requires an override trace");
    }
    if (conversion === null) {
      if (!applied.currency.equals(sourceAmount.currency)) {
        throw invalidPrice("a foreign source amount needs an explicit conversion");
      }
    } else {
      if (!conversion.exchangeRate.from.equals(sourceAmount.currency)) {
        throw invalidPrice("exchange rate does not start at the source currency");
      }
      if (!conversion.exchangeRate.to.equals(applied.currency)) {
        throw invalidPrice("exchange rate does not end at the applied currency");
      }
    }

    this.applied = applied;
    this.sourceAmount = sourceAmount;
    this.kind = props.kind;
    this.reference = reference;
    this.override = override;
    this.conversion = conversion;
    Object.freeze(this);
  }

  static fromInput(
    input: LinePriceInput,
    documentCurrency: Currency,
    mode: RoundingMode,
  ): PriceSnapshot {
    if (typeof input !== "object" || input === null) {
      throw invalidPrice("unitPrice must be an object");
    }
    const amount = CalculationRules.requireMoney(input.amount, "unit price", invalidPrice, {
      nonNegative: true,
    });
    const conversion = parseConversion(input.conversion);

    let applied: Money;
    if (conversion === null) {
      if (!amount.currency.equals(documentCurrency)) {
        throw CommercialCalculationError.unconvertedCurrency(
          `${amount.currency.code} cannot be used in a ${documentCurrency.code} document`,
        );
      }
      applied = amount;
    } else {
      if (!conversion.exchangeRate.from.equals(amount.currency)) {
        throw invalidPrice("exchange rate does not start at the source currency");
      }
      if (!conversion.exchangeRate.to.equals(documentCurrency)) {
        throw invalidPrice("exchange rate does not end at the document currency");
      }
      applied = CalculationRules.convert(conversion.exchangeRate, amount, mode);
    }

    if (input.kind === "reference") {
      if (input.source !== "list" && input.source !== "offer") {
        throw invalidPrice("reference source must be list or offer");
      }
      const referenceId = CalculationRules.optionalText(
        input.referenceId,
        "referenceId",
        invalidPrice,
      );
      const validity = parseOptionalValidity(input.validity);
      return new PriceSnapshot({
        applied,
        sourceAmount: amount,
        kind: "reference",
        reference: { source: input.source, referenceId, validity },
        override: parseOverride(input.override, false),
        conversion,
      });
    }

    if (input.kind === "manual") {
      return new PriceSnapshot({
        applied,
        sourceAmount: amount,
        kind: "manual",
        reference: null,
        override: parseOverride(input.override, true),
        conversion,
      });
    }

    throw invalidPrice("kind must be reference or manual");
  }
}

function parseConversion(value: unknown): PriceConversionSnapshot | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "object") {
    throw invalidPrice("conversion must be an object");
  }
  const candidate = value as {
    readonly exchangeRate?: unknown;
    readonly source?: unknown;
    readonly validity?: unknown;
  };
  if (!(candidate.exchangeRate instanceof ExchangeRate)) {
    throw invalidPrice("conversion exchangeRate must be an ExchangeRate");
  }
  const source = CalculationRules.requireNonEmptyText(
    candidate.source,
    "conversion source",
    invalidPrice,
  );
  const validity = CalculationRules.requireValidityWindow(
    candidate.validity,
    "conversion validity",
    invalidPrice,
  );
  return Object.freeze({ exchangeRate: candidate.exchangeRate, source, validity });
}

function parseOptionalValidity(value: unknown): ValidityWindow | null {
  if (value === undefined || value === null) {
    return null;
  }
  return CalculationRules.requireValidityWindow(value, "reference validity", invalidPrice);
}

function parseOverride(value: unknown, required: boolean): PriceOverrideTrace | null {
  if (value === undefined || value === null) {
    if (required) {
      throw invalidPrice("manual price requires an override trace");
    }
    return null;
  }
  if (typeof value !== "object") {
    throw invalidPrice("override trace must be an object");
  }
  const candidate = value as {
    readonly source?: unknown;
    readonly referencePrice?: unknown;
    readonly actorId?: unknown;
    readonly reason?: unknown;
  };
  const source = CalculationRules.requireNonEmptyText(
    candidate.source,
    "override source",
    invalidPrice,
  );
  const actorId = CalculationRules.requireNonEmptyText(
    candidate.actorId,
    "override actorId",
    invalidPrice,
  );
  const reason = CalculationRules.requireNonEmptyText(
    candidate.reason,
    "override reason",
    invalidPrice,
  );
  const referencePrice =
    candidate.referencePrice === undefined || candidate.referencePrice === null
      ? null
      : CalculationRules.requireMoney(
          candidate.referencePrice,
          "override referencePrice",
          invalidPrice,
          {
            nonNegative: true,
          },
        );
  return Object.freeze({ source, referencePrice, actorId, reason });
}

function normalizeReference(value: unknown): PriceReferenceSnapshot | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "object") {
    throw invalidPrice("reference must be an object");
  }
  const candidate = value as {
    readonly source?: unknown;
    readonly referenceId?: unknown;
    readonly validity?: unknown;
  };
  if (candidate.source !== "list" && candidate.source !== "offer") {
    throw invalidPrice("reference source must be list or offer");
  }
  const referenceId = CalculationRules.optionalText(
    candidate.referenceId,
    "referenceId",
    invalidPrice,
  );
  const validity = parseOptionalValidity(candidate.validity);
  return Object.freeze({ source: candidate.source, referenceId, validity });
}
