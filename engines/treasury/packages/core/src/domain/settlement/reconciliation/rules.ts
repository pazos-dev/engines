import { DateRules, TextRules } from "../../shared/index.js";
import type { Reconciliation } from "./reconciliation.js";
import { ReconciliationError } from "./errors.js";

export const RECONCILIATION_TARGET_KINDS = Object.freeze(["payment", "receipt"] as const);
export type ReconciliationTargetKind = (typeof RECONCILIATION_TARGET_KINDS)[number];

/** Reglas de la conciliacion manual: marca un movimiento sin cruce ni importacion (DT2). */
export class ReconciliationRules {
  private constructor() {}

  static targetKind(value: unknown): ReconciliationTargetKind {
    for (const kind of RECONCILIATION_TARGET_KINDS) {
      if (kind === value) {
        return kind;
      }
    }
    throw ReconciliationError.invalidTargetKind();
  }

  static targetId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw ReconciliationError.invalidTargetId();
    }
    return value;
  }

  static date(value: unknown): string {
    if (!DateRules.isIsoDate(value)) {
      throw ReconciliationError.invalidDate();
    }
    return value;
  }

  static statementReference(value: unknown): string | null {
    if (value === undefined || value === null) {
      return null;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw ReconciliationError.invalidStatementReference();
    }
    return value;
  }

  static isReconciled(
    reconciliations: readonly Reconciliation[],
    targetKind: ReconciliationTargetKind,
    targetId: string,
  ): boolean {
    return reconciliations.some(
      (reconciliation) =>
        reconciliation.targetKind === targetKind && reconciliation.targetId === targetId,
    );
  }

  static assertNotReconciled(
    reconciliations: readonly Reconciliation[],
    targetKind: ReconciliationTargetKind,
    targetId: string,
  ): void {
    if (ReconciliationRules.isReconciled(reconciliations, targetKind, targetId)) {
      throw ReconciliationError.alreadyReconciled(targetKind, targetId);
    }
  }
}
