import { Allocation, AllocationError, CompanyScope, IdempotencyError } from "../../domain/index.js";
import type { Allocation as AllocationRecord, Payment, Receipt } from "../../domain/index.js";
import {
  allocationFingerprint,
  parseAllocationInput,
  paymentIdFromText,
  receiptIdFromText,
  sameAllocationRecord,
} from "./command-inputs.js";
import { claimIdempotency, completeIdempotency, replayAllocation } from "./command-support.js";
import type { RecordAllocationDto, RecordAllocationResult } from "./dto.js";
import { SettlementApplicationError } from "./errors.js";
import { allocationToDto } from "./mappers.js";
import { buildAllocationRecordedMessage } from "./outbox.js";
import type { SettlementUnitOfWork } from "./ports.js";

export async function recordAllocationOperation(
  unitOfWork: SettlementUnitOfWork,
  scope: CompanyScope,
  dto: RecordAllocationDto,
): Promise<RecordAllocationResult> {
  const authorized = CompanyScope.from(scope);
  const input = parseAllocationInput(dto);
  return unitOfWork.run(authorized, async (tx) => {
    const operation = "record-allocation";
    const claim = await claimIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      allocationFingerprint(input),
    );
    if (claim.status === "replayed") {
      return Object.freeze({
        status: "alreadyRecorded" as const,
        allocation: replayAllocation(claim.result),
      });
    }

    let payment: Payment | undefined;
    let receipt: Receipt | undefined;
    let sourceAllocations: readonly AllocationRecord[];
    if (input.paymentId !== null) {
      const paymentId = paymentIdFromText(input.paymentId);
      const found = await tx.payments.findById(paymentId);
      if (found === null) {
        throw SettlementApplicationError.targetNotFound("payment", input.paymentId);
      }
      payment = found;
      sourceAllocations = await tx.allocations.listByPayment(paymentId);
    } else {
      if (input.receiptId === null) {
        throw AllocationError.missingSource();
      }
      const receiptId = receiptIdFromText(input.receiptId);
      const found = await tx.receipts.findById(receiptId);
      if (found === null) {
        throw SettlementApplicationError.targetNotFound("receipt", input.receiptId);
      }
      receipt = found;
      sourceAllocations = await tx.allocations.listByReceipt(receiptId);
    }
    // El tope de la obligacion es acumulativo entre orígenes: se suman las imputaciones de todos.
    const knownIds = new Set(sourceAllocations.map((allocation) => allocation.id.value));
    const obligationAllocations = await tx.allocations.listByObligation(input.obligation.id);
    const allocations = [
      ...sourceAllocations,
      ...obligationAllocations.filter((allocation) => !knownIds.has(allocation.id.value)),
    ].filter((allocation) => allocation.idempotencyKey !== input.idempotencyKey);
    const cancellations = await tx.cancellations.list();

    const allocation = new Allocation(
      {
        id: tx.idGenerator.newId(),
        idempotencyKey: input.idempotencyKey,
        ...(input.paymentId === null ? {} : { paymentId: input.paymentId }),
        ...(input.receiptId === null ? {} : { receiptId: input.receiptId }),
        date: input.date,
        amount: input.amount,
        obligation: input.obligation,
        exchangeRate: input.exchangeRate,
      },
      {
        payment,
        receipt,
        allocations,
        cancellations,
      },
    );
    const insertion = await tx.allocations.insert(allocation);
    if (insertion.status === "alreadyRecorded") {
      if (!sameAllocationRecord(insertion.allocation, allocation)) {
        throw IdempotencyError.keyConflict(operation, input.idempotencyKey);
      }
      const existing = allocationToDto(insertion.allocation);
      await completeIdempotency(
        tx,
        operation,
        input.idempotencyKey,
        claim.claimId,
        insertion.allocation.id.value,
        existing,
      );
      return Object.freeze({ status: "alreadyRecorded" as const, allocation: existing });
    }
    if (insertion.status === "idTaken") {
      throw SettlementApplicationError.idTaken("allocation", allocation.id.value);
    }

    const result = allocationToDto(allocation);
    await tx.outbox.enqueue(buildAllocationRecordedMessage(authorized, allocation));
    await completeIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      claim.claimId,
      allocation.id.value,
      result,
    );
    return Object.freeze({ status: "created" as const, allocation: result });
  });
}
