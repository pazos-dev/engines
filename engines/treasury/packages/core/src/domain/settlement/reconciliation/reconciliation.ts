import type { CreateReconciliationDto } from "./dto.js";
import { ReconciliationRules, type ReconciliationTargetKind } from "./rules.js";
import { ReconciliationId } from "./value-objects/reconciliation-id.js";

/** Registro inmutable que marca un movimiento como conciliado manualmente (DT2). */
export class Reconciliation {
  readonly id: ReconciliationId;
  readonly targetKind: ReconciliationTargetKind;
  readonly targetId: string;
  readonly date: string;
  readonly statementReference: string | null;

  constructor(dto: CreateReconciliationDto, existing: readonly Reconciliation[] = []) {
    const targetKind = ReconciliationRules.targetKind(dto.targetKind);
    const targetId = ReconciliationRules.targetId(dto.targetId);
    ReconciliationRules.assertNotReconciled(existing, targetKind, targetId);

    this.id = new ReconciliationId(dto.id);
    this.targetKind = targetKind;
    this.targetId = targetId;
    this.date = ReconciliationRules.date(dto.date);
    this.statementReference = ReconciliationRules.statementReference(dto.statementReference);
    Object.freeze(this);
  }

  equals(other: Reconciliation): boolean {
    return other instanceof Reconciliation && this.id.equals(other.id);
  }
}
