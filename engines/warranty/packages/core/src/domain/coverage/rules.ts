import { Quantity } from "../shared/index.js";
import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import { CoverageTransferError } from "./errors.js";
import type { ReplacementPolicy } from "../policies/index.js";

/** Reglas de validacion de una transferencia de cobertura por entrega de reemplazo. */
export class CoverageTransferRules {
  private constructor() {}

  static requireId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw CoverageTransferError.invalidId();
    }
    return value;
  }

  static requireLineId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw CoverageTransferError.invalidLineId();
    }
    return value;
  }

  static requireExecutionId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw CoverageTransferError.invalidExecutionId();
    }
    return value;
  }

  static requireRevision(value: unknown): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw CoverageTransferError.invalidRevision();
    }
    return value;
  }

  static requireQuantity(value: unknown): Quantity {
    if (value instanceof Quantity) {
      return value;
    }
    if (typeof value !== "string") {
      throw CoverageTransferError.invalidQuantity();
    }
    try {
      return Quantity.fromDecimal(value);
    } catch {
      throw CoverageTransferError.invalidQuantity();
    }
  }

  static parseContinuityPolicy(value: unknown): ReplacementPolicy {
    if (value === "remaining" || value === "restart" || value === "manual") {
      return value;
    }
    throw CoverageTransferError.invalidPolicy();
  }

  static parseOccurredAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CoverageTransferError.invalidOccurredAt());
  }

  static parseRecordedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CoverageTransferError.invalidRecordedAt());
  }

  static parseSuccessorStartsAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CoverageTransferError.invalidPeriod());
  }

  static parseSuccessorEndsAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CoverageTransferError.invalidPeriod());
  }

  static requireActorId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw CoverageTransferError.invalidActorId();
    }
    return value;
  }

  static optionalReason(value: unknown): string | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw CoverageTransferError.invalidReason();
    }
    return value;
  }

  static requireManualReason(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw CoverageTransferError.invalidPeriod(
        "manual replacement continuity requires an explicit non-empty reason",
      );
    }
    return value;
  }
}
