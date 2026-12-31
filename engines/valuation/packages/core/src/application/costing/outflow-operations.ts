import {
  CompanyScope,
  CostOutflowRecord,
  CostOutflowRecordId,
  MovementChronologyRules,
} from "../../domain/index.js";
import type { CostOutflowPurpose } from "../../domain/index.js";
import {
  outflowFingerprint,
  parseLossInput,
  parsePurchaseReturnInput,
  parseServiceConsumptionInput,
  sameOutflowInput,
} from "./command-inputs.js";
import type { ParsedOutflowInput } from "./command-inputs.js";
import {
  alreadyRecordedOutflow,
  claimIdempotency,
  completeIdempotency,
  replayOutflow,
} from "./command-support.js";
import { consumeFromState } from "./cost-state.js";
import type {
  RecordCostLossDto,
  RecordCostLossResult,
  RecordCostOutflowResult,
  RecordCostPurchaseReturnDto,
  RecordCostPurchaseReturnResult,
  RecordCostServiceConsumptionDto,
  RecordCostServiceConsumptionResult,
} from "./dto.js";
import { CostingApplicationError } from "./errors.js";
import { costOutflowRecordToDto } from "./mappers.js";
import { buildCostOutflowRecordedMessage } from "./outbox.js";
import type { CostingUnitOfWork } from "./ports.js";

function operationFor(purpose: CostOutflowPurpose): string {
  if (purpose === "loss") return "record-cost-loss";
  if (purpose === "service-consumption") return "record-cost-service-consumption";
  return "record-cost-purchase-return";
}

export async function recordLossOperation(
  unitOfWork: CostingUnitOfWork,
  scope: CompanyScope,
  dto: RecordCostLossDto,
): Promise<RecordCostLossResult> {
  const authorized = CompanyScope.from(scope);
  const input = parseLossInput(dto);
  return runOutflowOperation(unitOfWork, authorized, input);
}

export async function recordServiceConsumptionOperation(
  unitOfWork: CostingUnitOfWork,
  scope: CompanyScope,
  dto: RecordCostServiceConsumptionDto,
): Promise<RecordCostServiceConsumptionResult> {
  const authorized = CompanyScope.from(scope);
  const input = parseServiceConsumptionInput(dto);
  return runOutflowOperation(unitOfWork, authorized, input);
}

export async function recordPurchaseReturnOperation(
  unitOfWork: CostingUnitOfWork,
  scope: CompanyScope,
  dto: RecordCostPurchaseReturnDto,
): Promise<RecordCostPurchaseReturnResult> {
  const authorized = CompanyScope.from(scope);
  const input = parsePurchaseReturnInput(dto);
  return runOutflowOperation(unitOfWork, authorized, input);
}

async function runOutflowOperation(
  unitOfWork: CostingUnitOfWork,
  authorized: CompanyScope,
  input: ParsedOutflowInput,
): Promise<RecordCostOutflowResult> {
  const operation = operationFor(input.purpose);
  return unitOfWork.run(authorized, async (tx) => {
    const claim = await claimIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      outflowFingerprint(input),
    );
    if (claim !== null && claim.status === "replayed") {
      return alreadyRecordedOutflow(replayOutflow(claim.result, operation));
    }

    const existing = await tx.ledger.outflows.findBySource(input.source);
    if (existing !== null) {
      if (!sameOutflowInput(existing, input)) {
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
          costOutflowRecordToDto(existing),
        );
      }
      return alreadyRecordedOutflow(existing);
    }

    const state = await tx.costStates.find(input.articleId, input.warehouseId);
    if (state === null) {
      throw CostingApplicationError.costStateNotFound(
        input.articleId.value,
        input.warehouseId.value,
      );
    }
    const lastMovementAt = await tx.ledger.lastMovementAt(input.articleId, input.warehouseId);
    MovementChronologyRules.assertNotRetroactive(lastMovementAt ?? undefined, input.occurredAt);

    const consumed = consumeFromState(state, input.quantity, input.targetEntryId);
    const record = CostOutflowRecord.create({
      id: CostOutflowRecordId.from(tx.idGenerator.newId()),
      purpose: input.purpose,
      articleId: input.articleId,
      warehouseId: input.warehouseId,
      source: input.source,
      quantity: input.quantity,
      cost: consumed.cost,
      method: consumed.method,
      consumedLayers: consumed.consumedLayers,
      ...(input.targetEntryId === undefined ? {} : { targetEntryId: input.targetEntryId }),
      occurredAt: input.occurredAt,
      recordedAt: tx.clock.now(),
    });
    const insertion = await tx.ledger.outflows.insert(record);
    if (insertion.status === "alreadyRecorded") {
      if (!sameOutflowInput(insertion.record, input)) {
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
          insertion.record.id.value,
          costOutflowRecordToDto(insertion.record),
        );
      }
      return alreadyRecordedOutflow(insertion.record);
    }

    await tx.costStates.save(consumed.state);
    await tx.outbox.enqueue(buildCostOutflowRecordedMessage(authorized, record));
    if (claim !== null) {
      await completeIdempotency(
        tx,
        operation,
        input.idempotencyKey,
        claim.claimId,
        record.id.value,
        costOutflowRecordToDto(record),
      );
    }
    return Object.freeze({
      status: "created" as const,
      record: costOutflowRecordToDto(record),
    });
  });
}
