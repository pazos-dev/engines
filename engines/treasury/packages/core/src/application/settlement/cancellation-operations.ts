import type { Money } from "@pazos-dev/money";
import {
  AllocationId,
  Cancellation,
  CompanyScope,
  PaymentId,
  ReceiptId,
} from "../../domain/index.js";
import type { CancellationTargetKind } from "../../domain/index.js";
import { cancellationFingerprint, parseCancellationInput } from "./command-inputs.js";
import { claimIdempotency, completeIdempotency, replayCancellation } from "./command-support.js";
import type { CancelMovementDto, CancelMovementResult } from "./dto.js";
import { SettlementApplicationError } from "./errors.js";
import { cancellationToDto } from "./mappers.js";
import { buildMovementCancelledMessage } from "./outbox.js";
import type { SettlementTransaction, SettlementUnitOfWork } from "./ports.js";

export async function cancelMovementOperation(
  unitOfWork: SettlementUnitOfWork,
  scope: CompanyScope,
  dto: CancelMovementDto,
): Promise<CancelMovementResult> {
  const authorized = CompanyScope.from(scope);
  const input = parseCancellationInput(dto);
  return unitOfWork.run(authorized, async (tx) => {
    const operation = "cancel-movement";
    const claim = await claimIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      cancellationFingerprint(input),
    );
    if (claim.status === "replayed") {
      return Object.freeze({
        status: "alreadyRecorded" as const,
        cancellation: replayCancellation(claim.result),
      });
    }

    const amount = await resolveTargetAmount(tx, input.targetKind, input.targetId);
    const existing = await tx.cancellations.listByTarget(input.targetKind, input.targetId);
    const cancellation = new Cancellation(
      {
        id: tx.idGenerator.newId(),
        targetKind: input.targetKind,
        targetId: input.targetId,
        reason: input.reason,
        date: input.date,
        amount,
      },
      existing,
    );
    const insertion = await tx.cancellations.insert(cancellation);
    if (insertion.status === "idTaken") {
      throw SettlementApplicationError.idTaken("cancellation", cancellation.id.value);
    }

    const result = cancellationToDto(cancellation);
    await tx.outbox.enqueue(buildMovementCancelledMessage(authorized, cancellation));
    await completeIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      claim.claimId,
      cancellation.id.value,
      result,
    );
    return Object.freeze({ status: "created" as const, cancellation: result });
  });
}

async function resolveTargetAmount(
  tx: SettlementTransaction,
  targetKind: CancellationTargetKind,
  targetId: string,
): Promise<Money> {
  if (targetKind === "payment") {
    const payment = await tx.payments.findById(new PaymentId(targetId));
    if (payment === null) {
      throw SettlementApplicationError.targetNotFound("payment", targetId);
    }
    return payment.amount;
  }
  if (targetKind === "receipt") {
    const receipt = await tx.receipts.findById(new ReceiptId(targetId));
    if (receipt === null) {
      throw SettlementApplicationError.targetNotFound("receipt", targetId);
    }
    return receipt.amount;
  }
  const allocation = await tx.allocations.findById(new AllocationId(targetId));
  if (allocation === null) {
    throw SettlementApplicationError.targetNotFound("allocation", targetId);
  }
  return allocation.amount;
}
