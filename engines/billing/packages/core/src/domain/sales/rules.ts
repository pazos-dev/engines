import { Currency, Decimal, Money } from "@pazos-dev/money";

import { RoundingPolicy } from "../calculation/index.js";
import type { DiscountInput } from "../calculation/index.js";
import type { DomainError } from "../shared/index.js";
import { PartySnapshot } from "./value-objects/party-snapshot.js";

export interface TermsErrorFactory {
  invalidCounterparty(): DomainError;
  invalidCurrency(): DomainError;
  invalidPricesIncludeTaxes(): DomainError;
  invalidRoundingPolicy(): DomainError;
  invalidValidity(): DomainError;
  invalidGlobalDiscount(detail: string): DomainError;
  invalidRevision(): DomainError;
}

/** Reglas compartidas de los terminos comerciales de presupuestos y ventas. */
export class SalesRules {
  private constructor() {}

  static text(value: unknown, create: () => DomainError): string {
    if (typeof value !== "string" || value.trim() === "") {
      throw create();
    }
    return value.trim();
  }

  static currency(value: unknown, create: () => DomainError): Currency {
    if (!(value instanceof Currency)) {
      throw create();
    }
    return value;
  }

  static pricesIncludeTaxes(value: unknown, create: () => DomainError): boolean {
    if (typeof value !== "boolean") {
      throw create();
    }
    return value;
  }

  static roundingPolicy(value: unknown, create: () => DomainError): RoundingPolicy {
    if (!(value instanceof RoundingPolicy)) {
      throw create();
    }
    return value;
  }

  static validity(value: unknown, create: () => DomainError): Date | null {
    if (value === undefined || value === null) {
      return null;
    }
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
      throw create();
    }
    return new Date(value.getTime());
  }

  static party(value: unknown, create: () => DomainError): PartySnapshot {
    if (!(value instanceof PartySnapshot)) {
      throw create();
    }
    return value;
  }

  static revision(value: unknown, create: () => DomainError): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw create();
    }
    return value;
  }

  static globalDiscount(
    value: unknown,
    create: (detail: string) => DomainError,
  ): DiscountInput | null {
    if (value === undefined || value === null) {
      return null;
    }
    if (typeof value !== "object") {
      throw create("expected an object");
    }
    const candidate = value as {
      readonly kind?: unknown;
      readonly amount?: unknown;
      readonly rate?: unknown;
    };
    if (candidate.kind === "amount" && candidate.amount instanceof Money) {
      return Object.freeze({ kind: "amount", amount: candidate.amount });
    }
    if (candidate.kind === "rate" && candidate.rate instanceof Decimal) {
      return Object.freeze({ kind: "rate", rate: candidate.rate });
    }
    throw create("unsupported discount shape");
  }
}
