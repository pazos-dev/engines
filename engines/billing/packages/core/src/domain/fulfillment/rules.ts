import { Decimal } from "@pazos-dev/money";

import type { DomainError } from "../shared/index.js";
import { FulfillmentError } from "./errors.js";

const ZERO = Decimal.fromDecimal("0");
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export type StockPolicy = "reserve" | "backorder";

/** Reglas puras de cumplimiento: textos, cantidades enteras positivas, lotes y politicas. */
export class FulfillmentRules {
  private constructor() {}

  static text(value: unknown, create: () => DomainError): string {
    if (typeof value !== "string" || value.trim() === "") {
      throw create();
    }
    return value.trim();
  }

  static positiveInteger(
    value: unknown,
    create: (detail: string) => DomainError = FulfillmentError.invalidQuantity,
  ): Decimal {
    if (!(value instanceof Decimal)) {
      throw create("expected a Decimal");
    }
    if (value.compare(ZERO) <= 0) {
      throw create("must be greater than zero");
    }
    const divisor = 10n ** BigInt(value.scale);
    if (value.coefficient % divisor !== 0n) {
      throw create("must be a whole number");
    }
    const whole = value.coefficient / divisor;
    if (whole <= 0n || whole > MAX_SAFE) {
      throw create("must fit a positive safe integer");
    }
    return value;
  }

  static stockPolicy(value: unknown): StockPolicy {
    if (value === undefined || value === null) return "reserve";
    if (value !== "reserve" && value !== "backorder") {
      throw FulfillmentError.invalidStockPolicy(value);
    }
    return value;
  }

  static expiresAt(value: unknown): Date | null {
    if (value === undefined || value === null) return null;
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
      throw FulfillmentError.invalidExpiresAt();
    }
    return new Date(value.getTime());
  }

  static occurredAt(value: unknown): Date | null {
    if (value === undefined || value === null) return null;
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
      throw FulfillmentError.invalidOccurredAt();
    }
    return new Date(value.getTime());
  }
}
