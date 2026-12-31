import { DomainError } from "../../shared/index.js";

/** Errores de la conciliacion manual por movimiento con referencia de extracto opcional (DT2). */
export class ReconciliationError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "reconciliation id must be a non-empty string"): ReconciliationError {
    return new ReconciliationError(message, "InvalidReconciliationIdError");
  }

  static invalidTargetKind(
    message = "reconciliation targetKind must be payment or receipt",
  ): ReconciliationError {
    return new ReconciliationError(message, "InvalidReconciliationTargetKindError");
  }

  static invalidTargetId(
    message = "reconciliation targetId must be a non-empty string",
  ): ReconciliationError {
    return new ReconciliationError(message, "InvalidReconciliationTargetIdError");
  }

  static invalidDate(
    message = "reconciliation date must be a valid YYYY-MM-DD date",
  ): ReconciliationError {
    return new ReconciliationError(message, "InvalidReconciliationDateError");
  }

  static invalidStatementReference(
    message = "reconciliation statementReference must be a non-empty string or null",
  ): ReconciliationError {
    return new ReconciliationError(message, "InvalidReconciliationStatementReferenceError");
  }

  static alreadyReconciled(targetKind: string, targetId: string): ReconciliationError {
    return new ReconciliationError(
      `the ${targetKind} ${targetId} is already reconciled`,
      "ReconciliationAlreadyReconciledError",
    );
  }
}
