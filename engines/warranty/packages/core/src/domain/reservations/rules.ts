import { Decimal } from "@pazos-dev/money";
import { Quantity } from "../shared/index.js";
import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import { CoverageError } from "./errors.js";

const NON_NEGATIVE_DECIMAL = /^[0-9]+(\.[0-9]{1,12})?$/;

export const RESERVATION_STATUSES = Object.freeze(["active", "released", "consumed"] as const);

export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** Reglas de validacion de reservas de cobertura y su intervalo activo. */
export class CoverageReservationRules {
  private constructor() {}

  static parseStatus(value: unknown): ReservationStatus {
    if (value === "active" || value === "released" || value === "consumed") {
      return value;
    }
    throw CoverageError.invalidStatus();
  }

  static requireRevision(value: unknown): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw CoverageError.invalidRevision();
    }
    return value;
  }

  static requireLineId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw CoverageError.invalidLineId();
    }
    return value;
  }

  static requireQuantity(value: unknown): Quantity {
    if (value instanceof Quantity) {
      return value;
    }
    if (typeof value !== "string") {
      throw CoverageError.invalidQuantity();
    }
    try {
      return Quantity.fromDecimal(value);
    } catch {
      throw CoverageError.invalidQuantity();
    }
  }

  static parseExecutedBaseline(value: unknown): string {
    if (value === undefined || value === null) {
      return "0";
    }
    if (typeof value !== "string" || !NON_NEGATIVE_DECIMAL.test(value)) {
      throw CoverageError.invalidExecutedBaseline();
    }
    try {
      if (Decimal.fromDecimal(value).compare(Decimal.fromDecimal("0")) < 0) {
        throw CoverageError.invalidExecutedBaseline();
      }
    } catch {
      throw CoverageError.invalidExecutedBaseline();
    }
    return value;
  }

  static parseCreatedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CoverageError.invalidCreatedAt());
  }

  static optionalReleasedAt(value: unknown): Date | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    return InstantRules.parseInstant(value, () => CoverageError.invalidReleasedAt());
  }

  static parseAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CoverageError.invalidAt());
  }

  static requireActorId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw CoverageError.invalidActorId();
    }
    return value;
  }

  static requireReason(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw CoverageError.invalidReason();
    }
    return value;
  }
}
