import { CompanyScope, PaymentId, ReceiptId, Reconciliation } from "../../domain/index.js";
import type { ReconciliationTargetKind } from "../../domain/index.js";
import { parseReconciliationInput, reconciliationFingerprint } from "./command-inputs.js";
import { claimIdempotency, completeIdempotency, replayReconciliation } from "./command-support.js";
import type { ReconcileMovementDto, ReconcileMovementResult } from "./dto.js";
import { SettlementApplicationError } from "./errors.js";
import { reconciliationToDto } from "./mappers.js";
import { buildMovementReconciledMessage } from "./outbox.js";
import type { SettlementTransaction, SettlementUnitOfWork } from "./ports.js";

export async function reconcileMovementOperation(
  unitOfWork: SettlementUnitOfWork,
  scope: CompanyScope,
  dto: ReconcileMovementDto,
): Promise<ReconcileMovementResult> {
  const authorized = CompanyScope.from(scope);
  const input = parseReconciliationInput(dto);
  return unitOfWork.run(authorized, async (tx) => {
    const operation = "reconcile-movement";
    const claim = await claimIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      reconciliationFingerprint(input),
    );
    if (claim.status === "replayed") {
      return Object.freeze({
        status: "alreadyRecorded" as const,
        reconciliation: replayReconciliation(claim.result),
      });
    }

    await assertMovementExists(tx, input.targetKind, input.targetId);
    const existing = await tx.reconciliations.listByTarget(input.targetKind, input.targetId);
    const reconciliation = new Reconciliation(
      {
        id: tx.idGenerator.newId(),
        targetKind: input.targetKind,
        targetId: input.targetId,
        date: input.date,
        statementReference: input.statementReference,
      },
      existing,
    );
    const insertion = await tx.reconciliations.insert(reconciliation);
    if (insertion.status === "idTaken") {
      throw SettlementApplicationError.idTaken("reconciliation", reconciliation.id.value);
    }

    const result = reconciliationToDto(reconciliation);
    await tx.outbox.enqueue(buildMovementReconciledMessage(authorized, reconciliation));
    await completeIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      claim.claimId,
      reconciliation.id.value,
      result,
    );
    return Object.freeze({ status: "created" as const, reconciliation: result });
  });
}

async function assertMovementExists(
  tx: SettlementTransaction,
  targetKind: ReconciliationTargetKind,
  targetId: string,
): Promise<void> {
  if (targetKind === "payment") {
    const payment = await tx.payments.findById(new PaymentId(targetId));
    if (payment === null) {
      throw SettlementApplicationError.targetNotFound("payment", targetId);
    }
    return;
  }
  const receipt = await tx.receipts.findById(new ReceiptId(targetId));
  if (receipt === null) {
    throw SettlementApplicationError.targetNotFound("receipt", targetId);
  }
}
