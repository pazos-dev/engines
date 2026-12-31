import { CompanyScope, CostOfSaleRecordId, MovementChronologyRules } from "../../domain/index.js";
import { issueFingerprint, parseIssueInput, sameIssueInput } from "./command-inputs.js";
import {
  alreadyRecordedIssue,
  claimIdempotency,
  completeIdempotency,
  replayIssue,
} from "./command-support.js";
import { issueFromState } from "./cost-state.js";
import type { RecordCostIssueDto, RecordCostIssueResult } from "./dto.js";
import { CostingApplicationError } from "./errors.js";
import { costOfSaleRecordToDto } from "./mappers.js";
import { buildCostOfSaleRecordedMessage } from "./outbox.js";
import type { CostingUnitOfWork } from "./ports.js";

export async function recordIssueOperation(
  unitOfWork: CostingUnitOfWork,
  scope: CompanyScope,
  dto: RecordCostIssueDto,
): Promise<RecordCostIssueResult> {
  const authorized = CompanyScope.from(scope);
  const input = parseIssueInput(dto);
  return unitOfWork.run(authorized, async (tx) => {
    const operation = "record-cost-issue";
    const claim = await claimIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      issueFingerprint(input),
    );
    if (claim !== null && claim.status === "replayed") {
      return alreadyRecordedIssue(replayIssue(claim.result));
    }

    const existing = await tx.ledger.costOfSales.findBySource(input.source);
    if (existing !== null) {
      if (!sameIssueInput(existing, input)) {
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
          costOfSaleRecordToDto(existing),
        );
      }
      return alreadyRecordedIssue(existing);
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

    const applied = issueFromState(state, {
      id: CostOfSaleRecordId.from(tx.idGenerator.newId()),
      source: input.source,
      quantity: input.quantity,
      occurredAt: input.occurredAt,
      recordedAt: tx.clock.now(),
    });
    const insertion = await tx.ledger.costOfSales.insert(applied.record);
    if (insertion.status === "alreadyRecorded") {
      if (!sameIssueInput(insertion.record, input)) {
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
          costOfSaleRecordToDto(insertion.record),
        );
      }
      return alreadyRecordedIssue(insertion.record);
    }

    await tx.costStates.save(applied.state);
    await tx.outbox.enqueue(buildCostOfSaleRecordedMessage(authorized, applied.record));
    if (claim !== null) {
      await completeIdempotency(
        tx,
        operation,
        input.idempotencyKey,
        claim.claimId,
        applied.record.id.value,
        costOfSaleRecordToDto(applied.record),
      );
    }
    return Object.freeze({
      status: "created" as const,
      record: costOfSaleRecordToDto(applied.record),
    });
  });
}
