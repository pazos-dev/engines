import {
  CompanyScope,
  CostEntryId,
  CostLayerId,
  CostMethodResolver,
  CostTransferRecord,
  CostTransferRecordId,
  MovementChronologyRules,
  WeightedAverageState,
} from "../../domain/index.js";
import type { CostLayerChunk } from "../../domain/index.js";
import { parseTransferInput, sameTransferInput, transferFingerprint } from "./command-inputs.js";
import type { ParsedTransferInput } from "./command-inputs.js";
import {
  alreadyRecordedTransfer,
  claimIdempotency,
  completeIdempotency,
  replayTransfer,
} from "./command-support.js";
import { consumeFromState, stateForMethod, stateMethod } from "./cost-state.js";
import type { RecordCostTransferDto, RecordCostTransferResult } from "./dto.js";
import { CostingApplicationError } from "./errors.js";
import { costTransferRecordToDto } from "./mappers.js";
import { buildCostTransferRecordedMessage } from "./outbox.js";
import type { CostingTransaction, CostingUnitOfWork, CostState } from "./ports.js";

export async function recordTransferOperation(
  unitOfWork: CostingUnitOfWork,
  scope: CompanyScope,
  dto: RecordCostTransferDto,
): Promise<RecordCostTransferResult> {
  const authorized = CompanyScope.from(scope);
  const input = parseTransferInput(dto);
  const fingerprint = transferFingerprint(input);
  return unitOfWork.run(authorized, async (tx) => {
    await tx.configurationLock.acquireShared();
    const operation = "record-cost-transfer";
    const claim = await claimIdempotency(tx, operation, input.idempotencyKey, fingerprint);
    if (claim !== null && claim.status === "replayed") {
      return alreadyRecordedTransfer(replayTransfer(claim.result, operation));
    }

    const existing = await tx.ledger.transfers.findBySource(input.source);
    if (existing !== null) {
      if (!sameTransferInput(existing, input)) {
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
          costTransferRecordToDto(existing),
        );
      }
      return alreadyRecordedTransfer(existing);
    }

    const originIsFirst = input.originWarehouseId.value < input.destinationWarehouseId.value;
    const firstWarehouseId = originIsFirst ? input.originWarehouseId : input.destinationWarehouseId;
    const secondWarehouseId = originIsFirst
      ? input.destinationWarehouseId
      : input.originWarehouseId;
    const firstState = await tx.costStates.find(input.articleId, firstWarehouseId);
    const secondState = await tx.costStates.find(input.articleId, secondWarehouseId);
    const originState = originIsFirst ? firstState : secondState;
    const existingDestination = originIsFirst ? secondState : firstState;
    if (originState === null) {
      throw CostingApplicationError.costStateNotFound(
        input.articleId.value,
        input.originWarehouseId.value,
      );
    }
    const functionalCurrency = await tx.settings.findFunctionalCurrency();
    if (functionalCurrency === null) {
      throw CostingApplicationError.missingFunctionalCurrency();
    }
    const destinationMethod = CostMethodResolver.resolve(
      await tx.methodConfigs.list(),
      input.destinationWarehouseId,
    );
    const destinationState = stateForMethod(
      existingDestination,
      destinationMethod,
      input.articleId,
      input.destinationWarehouseId,
      functionalCurrency,
    );

    const originLast = await tx.ledger.lastMovementAt(input.articleId, input.originWarehouseId);
    MovementChronologyRules.assertNotRetroactive(originLast ?? undefined, input.occurredAt);
    const destinationLast = await tx.ledger.lastMovementAt(
      input.articleId,
      input.destinationWarehouseId,
    );
    MovementChronologyRules.assertNotRetroactive(destinationLast ?? undefined, input.occurredAt);

    const consumed = consumeFromState(originState, input.quantity);
    const transferId = CostTransferRecordId.from(tx.idGenerator.newId());
    const recordedAt = tx.clock.now();
    let nextDestinationState: CostState;
    if (destinationState instanceof WeightedAverageState) {
      nextDestinationState = destinationState.receiveCost(input.quantity, consumed.cost);
    } else {
      const chunks = buildTransferChunks(input, consumed, transferId, recordedAt, tx);
      nextDestinationState = destinationState.receiveCostChunks(chunks);
    }
    const record = CostTransferRecord.create({
      id: transferId,
      articleId: input.articleId,
      originWarehouseId: input.originWarehouseId,
      destinationWarehouseId: input.destinationWarehouseId,
      source: input.source,
      quantity: input.quantity,
      cost: consumed.cost,
      originMethod: consumed.method,
      destinationMethod: stateMethod(destinationState),
      consumedLayers: consumed.consumedLayers,
      occurredAt: input.occurredAt,
      recordedAt,
    });
    const insertion = await tx.ledger.transfers.insert(record);
    if (insertion.status === "alreadyRecorded") {
      if (!sameTransferInput(insertion.record, input)) {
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
          costTransferRecordToDto(insertion.record),
        );
      }
      return alreadyRecordedTransfer(insertion.record);
    }

    await tx.costStates.save(consumed.state);
    await tx.costStates.save(nextDestinationState);
    await tx.outbox.enqueue(buildCostTransferRecordedMessage(authorized, record));
    if (claim !== null) {
      await completeIdempotency(
        tx,
        operation,
        input.idempotencyKey,
        claim.claimId,
        record.id.value,
        costTransferRecordToDto(record),
      );
    }
    return Object.freeze({
      status: "created" as const,
      record: costTransferRecordToDto(record),
    });
  });
}

function buildTransferChunks(
  input: ParsedTransferInput,
  consumed: ReturnType<typeof consumeFromState>,
  transferId: CostTransferRecordId,
  recordedAt: Date,
  tx: CostingTransaction,
): readonly CostLayerChunk[] {
  if (consumed.method === "weighted-average") {
    return [
      {
        id: CostLayerId.from(tx.idGenerator.newId()),
        entryId: CostEntryId.from(`${transferId.value}:0`),
        quantity: input.quantity,
        cost: consumed.cost,
        source: input.source,
        occurredAt: input.occurredAt,
        recordedAt,
      },
    ];
  }
  return consumed.consumedLayers.map((layer, index) => ({
    id: CostLayerId.from(tx.idGenerator.newId()),
    entryId: CostEntryId.from(`${transferId.value}:${index}`),
    quantity: layer.quantity,
    cost: layer.cost,
    source: input.source,
    occurredAt: input.occurredAt,
    recordedAt,
  }));
}
