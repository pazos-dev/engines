import {
  ArticleId,
  CompanyScope,
  CostAdjustment,
  CostAdjustmentError,
  CostAdjustmentId,
  CostAdjustmentRules,
  CostEntryId,
  InstantRules,
  WarehouseId,
} from "../../domain/index.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";
import { requireCommandObject, requiredIdempotencyKey } from "./command-inputs.js";
import {
  alreadyRecordedAdjustment,
  claimIdempotency,
  completeIdempotency,
  replayAdjustment,
} from "./command-support.js";
import { applyAdjustmentToState } from "./cost-state.js";
import type { RecordCostAdjustmentDto, RecordCostAdjustmentResult } from "./dto.js";
import { CostingApplicationError } from "./errors.js";
import { costAdjustmentToDto, moneyFromDto } from "./mappers.js";
import type { CostingUnitOfWork } from "./ports.js";

export async function recordAdjustmentOperation(
  unitOfWork: CostingUnitOfWork,
  scope: CompanyScope,
  dto: RecordCostAdjustmentDto,
): Promise<RecordCostAdjustmentResult> {
  const authorized = CompanyScope.from(scope);
  requireCommandObject(dto);
  const idempotencyKey = requiredIdempotencyKey(dto.idempotencyKey);
  const articleId = ArticleId.from(dto.articleId);
  const warehouseId = WarehouseId.from(dto.warehouseId);
  const targetEntryId =
    dto.targetEntryId === undefined || dto.targetEntryId === null
      ? undefined
      : CostEntryId.from(dto.targetEntryId);
  const amount = moneyFromDto(dto.amount);
  const occurredAt = InstantRules.parseInstant(dto.occurredAt, () =>
    CostAdjustmentError.invalidOccurredAt(),
  );
  const fingerprint = sha256Hex(
    canonicalJson({
      articleId: articleId.value,
      warehouseId: warehouseId.value,
      targetEntryId: targetEntryId?.value ?? null,
      amount: amount.toJSON(),
      reason: dto.reason,
      occurredAt: occurredAt.toISOString(),
    }),
  );
  return unitOfWork.run(authorized, async (tx) => {
    const operation = "record-cost-adjustment";
    const claim = await claimIdempotency(tx, operation, idempotencyKey, fingerprint);
    if (claim !== null && claim.status === "replayed") {
      return alreadyRecordedAdjustment(replayAdjustment(claim.result));
    }
    const adjustment = CostAdjustment.create({
      id: CostAdjustmentId.from(tx.idGenerator.newId()),
      articleId,
      warehouseId,
      ...(targetEntryId === undefined ? {} : { targetEntryId }),
      amount,
      reason: dto.reason,
      occurredAt,
      recordedAt: tx.clock.now(),
    });
    const closedPeriods = await tx.closedPeriods.list();
    CostAdjustmentRules.assertAdjustmentAllowed(adjustment, closedPeriods);

    const state = await tx.costStates.find(articleId, warehouseId);
    if (state === null) {
      throw CostingApplicationError.costStateNotFound(articleId.value, warehouseId.value);
    }
    const nextState = applyAdjustmentToState(state, adjustment);
    await tx.costStates.save(nextState);
    await tx.ledger.adjustments.insert(adjustment);
    if (claim !== null) {
      await completeIdempotency(
        tx,
        operation,
        idempotencyKey,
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
