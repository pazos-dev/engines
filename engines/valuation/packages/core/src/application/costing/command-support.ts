import { IdempotencyError } from "../shared/index.js";
import type { IdempotencyClaimResult } from "../shared/index.js";
import type {
  CostAdjustment,
  CostEntry,
  CostOfSaleRecord,
  CostOutflowRecord,
  CostTransferRecord,
} from "../../domain/index.js";
import type {
  RecordCostAdjustmentResult,
  RecordCostEntryResult,
  RecordCostIssueResult,
  RecordCostOutflowResult,
  RecordCostTransferResult,
} from "./dto.js";
import {
  costAdjustmentFromDto,
  costAdjustmentToDto,
  costEntryFromDto,
  costEntryToDto,
  costOfSaleRecordFromDto,
  costOfSaleRecordToDto,
  costOutflowRecordFromDto,
  costOutflowRecordToDto,
  costTransferRecordFromDto,
  costTransferRecordToDto,
} from "./mappers.js";
import type { CostingTransaction } from "./ports.js";

export const COSTING_SCOPE = "costing";

export async function claimIdempotency(
  tx: CostingTransaction,
  operation: string,
  key: string | undefined,
  fingerprint: string,
): Promise<IdempotencyClaimResult | null> {
  if (key === undefined) return null;
  return tx.idempotency.claim({
    scope: COSTING_SCOPE,
    operation,
    key,
    fingerprint,
  });
}

export async function completeIdempotency(
  tx: CostingTransaction,
  operation: string,
  key: string | undefined,
  claimId: string,
  resultRef: string,
  result: unknown,
): Promise<void> {
  if (key === undefined) return;
  const done = await tx.idempotency.complete({
    scope: COSTING_SCOPE,
    operation,
    key,
    claimId,
    resultRef,
    result,
  });
  if (!done) {
    throw IdempotencyError.recordIncomplete(operation);
  }
}

export function replayEntry(result: unknown): CostEntry {
  try {
    return costEntryFromDto(result);
  } catch {
    throw IdempotencyError.recordIncomplete("record-cost-entry");
  }
}

export function replayIssue(result: unknown): CostOfSaleRecord {
  try {
    return costOfSaleRecordFromDto(result);
  } catch {
    throw IdempotencyError.recordIncomplete("record-cost-issue");
  }
}

export function replayAdjustment(result: unknown): CostAdjustment {
  try {
    return costAdjustmentFromDto(result);
  } catch {
    throw IdempotencyError.recordIncomplete("record-cost-adjustment");
  }
}

export function replayCustomerReturn(result: unknown): CostEntry {
  try {
    return costEntryFromDto(result);
  } catch {
    throw IdempotencyError.recordIncomplete("record-customer-return");
  }
}

export function replayOutflow(result: unknown, operation: string): CostOutflowRecord {
  try {
    return costOutflowRecordFromDto(result);
  } catch {
    throw IdempotencyError.recordIncomplete(operation);
  }
}

export function replayTransfer(result: unknown, operation: string): CostTransferRecord {
  try {
    return costTransferRecordFromDto(result);
  } catch {
    throw IdempotencyError.recordIncomplete(operation);
  }
}

export function alreadyRecordedEntry(entry: CostEntry): RecordCostEntryResult {
  return Object.freeze({ status: "alreadyRecorded" as const, entry: costEntryToDto(entry) });
}

export function alreadyRecordedIssue(record: CostOfSaleRecord): RecordCostIssueResult {
  return Object.freeze({
    status: "alreadyRecorded" as const,
    record: costOfSaleRecordToDto(record),
  });
}

export function alreadyRecordedAdjustment(adjustment: CostAdjustment): RecordCostAdjustmentResult {
  return Object.freeze({
    status: "alreadyRecorded" as const,
    adjustment: costAdjustmentToDto(adjustment),
  });
}

export function alreadyRecordedOutflow(record: CostOutflowRecord): RecordCostOutflowResult {
  return Object.freeze({
    status: "alreadyRecorded" as const,
    record: costOutflowRecordToDto(record),
  });
}

export function alreadyRecordedTransfer(record: CostTransferRecord): RecordCostTransferResult {
  return Object.freeze({
    status: "alreadyRecorded" as const,
    record: costTransferRecordToDto(record),
  });
}
