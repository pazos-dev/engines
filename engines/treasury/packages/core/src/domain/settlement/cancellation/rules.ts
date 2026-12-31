import type { Money } from "@pazos-dev/money";
import { DateRules, MoneyRules, TextRules } from "../../shared/index.js";
import type { Cancellation } from "./cancellation.js";
import { CancellationError } from "./errors.js";

export const CANCELLATION_TARGET_KINDS = Object.freeze([
  "payment",
  "receipt",
  "allocation",
] as const);
export type CancellationTargetKind = (typeof CANCELLATION_TARGET_KINDS)[number];

/** Reglas de la anulacion por movimiento inverso; nunca edita el movimiento original. */
export class CancellationRules {
  private constructor() {}

  static targetKind(value: unknown): CancellationTargetKind {
    for (const kind of CANCELLATION_TARGET_KINDS) {
      if (kind === value) {
        return kind;
      }
    }
    throw CancellationError.invalidTargetKind();
  }

  static targetId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw CancellationError.invalidTargetId();
    }
    return value;
  }

  static reason(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw CancellationError.invalidReason();
    }
    return TextRules.normalizeText(value);
  }

  static date(value: unknown): string {
    if (!DateRules.isIsoDate(value)) {
      throw CancellationError.invalidDate();
    }
    return value;
  }

  static amount(value: unknown): Money {
    if (!MoneyRules.isPositiveMoney(value)) {
      throw CancellationError.invalidAmount();
    }
    return value;
  }

  static isCancelled(
    cancellations: readonly Cancellation[],
    targetKind: CancellationTargetKind,
    targetId: string,
  ): boolean {
    return cancellations.some(
      (cancellation) =>
        cancellation.targetKind === targetKind && cancellation.targetId === targetId,
    );
  }

  static assertNotAlreadyCancelled(
    cancellations: readonly Cancellation[],
    targetKind: CancellationTargetKind,
    targetId: string,
  ): void {
    if (CancellationRules.isCancelled(cancellations, targetKind, targetId)) {
      throw CancellationError.alreadyCancelled(targetKind, targetId);
    }
  }
}
