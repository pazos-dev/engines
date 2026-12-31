import {
  CompanyScope,
  CostEntry,
  CostEntryId,
  CostMethodResolver,
  MovementChronologyRules,
} from "../../domain/index.js";
import { entryFingerprint, parseEntryInput, sameEntryInput } from "./command-inputs.js";
import {
  alreadyRecordedEntry,
  claimIdempotency,
  completeIdempotency,
  replayCustomerReturn,
} from "./command-support.js";
import { receiveIntoState, stateForMethod } from "./cost-state.js";
import type { RecordCostCustomerReturnDto, RecordCostCustomerReturnResult } from "./dto.js";
import { CostingApplicationError } from "./errors.js";
import { costEntryToDto } from "./mappers.js";
import { buildCustomerReturnRecordedMessage } from "./outbox.js";
import type { CostingUnitOfWork } from "./ports.js";

export async function recordCustomerReturnOperation(
  unitOfWork: CostingUnitOfWork,
  scope: CompanyScope,
  dto: RecordCostCustomerReturnDto,
): Promise<RecordCostCustomerReturnResult> {
  const authorized = CompanyScope.from(scope);
  const input = parseEntryInput(dto);
  return unitOfWork.run(authorized, async (tx) => {
    await tx.configurationLock.acquireShared();
    const operation = "record-customer-return";
    const claim = await claimIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      entryFingerprint(input),
    );
    if (claim !== null && claim.status === "replayed") {
      return alreadyRecordedEntry(replayCustomerReturn(claim.result));
    }

    const existing = await tx.ledger.entries.findBySource(input.source);
    if (existing !== null) {
      if (!sameEntryInput(existing, input)) {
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
          costEntryToDto(existing),
        );
      }
      return alreadyRecordedEntry(existing);
    }

    const functionalCurrency = await tx.settings.findFunctionalCurrency();
    if (functionalCurrency === null) {
      throw CostingApplicationError.missingFunctionalCurrency();
    }
    const method = CostMethodResolver.resolve(await tx.methodConfigs.list(), input.warehouseId);
    const entry = CostEntry.create({
      id: CostEntryId.from(tx.idGenerator.newId()),
      articleId: input.articleId,
      warehouseId: input.warehouseId,
      source: input.source,
      quantity: input.quantity,
      documentMoney: input.documentMoney,
      functionalCurrency,
      ...(input.exchangeRate === undefined ? {} : { exchangeRate: input.exchangeRate }),
      occurredAt: input.occurredAt,
      recordedAt: tx.clock.now(),
    });
    const lastMovementAt = await tx.ledger.lastMovementAt(input.articleId, input.warehouseId);
    MovementChronologyRules.assertNotRetroactive(lastMovementAt ?? undefined, entry.occurredAt);

    const existingState = await tx.costStates.find(input.articleId, input.warehouseId);
    const state = stateForMethod(
      existingState,
      method,
      input.articleId,
      input.warehouseId,
      functionalCurrency,
    );
    const insertion = await tx.ledger.entries.insert(entry);
    if (insertion.status === "alreadyRecorded") {
      if (!sameEntryInput(insertion.entry, input)) {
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
          insertion.entry.id.value,
          costEntryToDto(insertion.entry),
        );
      }
      return alreadyRecordedEntry(insertion.entry);
    }

    await tx.costStates.save(receiveIntoState(state, entry));
    await tx.outbox.enqueue(buildCustomerReturnRecordedMessage(authorized, entry));
    if (claim !== null) {
      await completeIdempotency(
        tx,
        operation,
        input.idempotencyKey,
        claim.claimId,
        entry.id.value,
        costEntryToDto(entry),
      );
    }
    return Object.freeze({ status: "created" as const, entry: costEntryToDto(entry) });
  });
}
