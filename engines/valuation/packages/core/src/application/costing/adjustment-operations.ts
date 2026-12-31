import {
  CompanyScope,
  CostAdjustment,
  CostAdjustmentId,
  CostAdjustmentRules,
} from "../../domain/index.js";
import {
  adjustmentFingerprint,
  parseAdjustmentInput,
  sameAdjustmentInput,
} from "./command-inputs.js";
import {
  alreadyRecordedAdjustment,
  claimIdempotency,
  completeIdempotency,
  replayAdjustment,
} from "./command-support.js";
import { applyAdjustmentToState } from "./cost-state.js";
import type { RecordCostAdjustmentDto, RecordCostAdjustmentResult } from "./dto.js";
import { CostingApplicationError } from "./errors.js";
import { costAdjustmentToDto } from "./mappers.js";
import type { CostingUnitOfWork } from "./ports.js";

export async function recordAdjustmentOperation(
  unitOfWork: CostingUnitOfWork,
  scope: CompanyScope,
  dto: RecordCostAdjustmentDto,
): Promise<RecordCostAdjustmentResult> {
  const authorized = CompanyScope.from(scope);
  const input = parseAdjustmentInput(dto);
  const fingerprint = adjustmentFingerprint(input);
  return unitOfWork.run(authorized, async (tx) => {
    const operation = "record-cost-adjustment";
    const claim = await claimIdempotency(tx, operation, input.idempotencyKey, fingerprint);
    if (claim !== null && claim.status === "replayed") {
      return alreadyRecordedAdjustment(replayAdjustment(claim.result));
    }

    const existing = await tx.ledger.adjustments.findBySource(input.source);
    if (existing !== null) {
      if (!sameAdjustmentInput(existing, input)) {
        throw CostingApplicationError.sourceReferenceConflict(
          input.source.kind,
          input.source.referenceId,
        );
      }
      if (claim !== null) {
        await completeIdempotency(
          tx,
          operation,
          input.idempotencyKey,
          claim.claimId,
          existing.id.value,
          costAdjustmentToDto(existing),
        );
      }
      return alreadyRecordedAdjustment(existing);
    }

    const adjustment = CostAdjustment.create({
      id: CostAdjustmentId.from(tx.idGenerator.newId()),
      articleId: input.articleId,
      warehouseId: input.warehouseId,
      source: input.source,
      ...(input.targetEntryId === undefined ? {} : { targetEntryId: input.targetEntryId }),
      amount: input.amount,
      reason: input.reason,
      occurredAt: input.occurredAt,
      recordedAt: tx.clock.now(),
    });
    const closedPeriods = await tx.closedPeriods.list();
    CostAdjustmentRules.assertAdjustmentAllowed(adjustment, closedPeriods);

    const state = await tx.costStates.find(input.articleId, input.warehouseId);
    if (state === null) {
      throw CostingApplicationError.costStateNotFound(
        input.articleId.value,
        input.warehouseId.value,
      );
    }
    const nextState = applyAdjustmentToState(state, adjustment);
    const insertion = await tx.ledger.adjustments.insert(adjustment);
    if (insertion.status === "alreadyRecorded") {
      if (!sameAdjustmentInput(insertion.adjustment, input)) {
        throw CostingApplicationError.sourceReferenceConflict(
          input.source.kind,
          input.source.referenceId,
        );
      }
      if (claim !== null) {
        await completeIdempotency(
          tx,
          operation,
          input.idempotencyKey,
          claim.claimId,
          insertion.adjustment.id.value,
          costAdjustmentToDto(insertion.adjustment),
        );
      }
      return alreadyRecordedAdjustment(insertion.adjustment);
    }

    await tx.costStates.save(nextState);
    if (claim !== null) {
      await completeIdempotency(
        tx,
        operation,
        input.idempotencyKey,
        claim.claimId,
        adjustment.id.value,
        costAdjustmentToDto(adjustment),
      );
    }
    return Object.freeze({
      status: "created" as const,
      adjustment: costAdjustmentToDto(adjustment),
    });
  });
}
