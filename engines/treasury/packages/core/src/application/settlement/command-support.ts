import { IdempotencyError } from "../../domain/index.js";
import type { IdempotencyClaimResult } from "../shared/index.js";
import type {
  AccountDto,
  AllocationDto,
  CancellationDto,
  PaymentDto,
  ReceiptDto,
  ReconciliationDto,
} from "./dto.js";
import {
  accountToDto,
  cancellationToDto,
  paymentToDto,
  receiptToDto,
  reconciliationToDto,
} from "./mappers.js";
import {
  accountFromDto,
  allocationDtoFrom,
  cancellationFromDto,
  paymentFromDto,
  receiptFromDto,
  reconciliationFromDto,
} from "./replay-mappers.js";
import type { SettlementTransaction } from "./ports.js";

export const SETTLEMENT_SCOPE = "settlement";

export async function claimIdempotency(
  tx: SettlementTransaction,
  operation: string,
  key: string,
  fingerprint: string,
): Promise<IdempotencyClaimResult> {
  return tx.idempotency.claim({
    scope: SETTLEMENT_SCOPE,
    operation,
    key,
    fingerprint,
  });
}

export async function completeIdempotency(
  tx: SettlementTransaction,
  operation: string,
  key: string,
  claimId: string,
  resultRef: string,
  result: unknown,
): Promise<void> {
  const done = await tx.idempotency.complete({
    scope: SETTLEMENT_SCOPE,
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

export function replayAccount(result: unknown): AccountDto {
  return replayAccountFor("register-account", result);
}

export function closedAccountReplay(result: unknown): AccountDto {
  return replayAccountFor("close-account", result);
}

export function replayPayment(result: unknown): PaymentDto {
  try {
    return paymentToDto(paymentFromDto(result));
  } catch {
    throw IdempotencyError.recordIncomplete("register-payment");
  }
}

export function replayReceipt(result: unknown): ReceiptDto {
  try {
    return receiptToDto(receiptFromDto(result));
  } catch {
    throw IdempotencyError.recordIncomplete("register-receipt");
  }
}

export function replayAllocation(result: unknown): AllocationDto {
  try {
    return allocationDtoFrom(result);
  } catch {
    throw IdempotencyError.recordIncomplete("record-allocation");
  }
}

export function replayCancellation(result: unknown): CancellationDto {
  try {
    return cancellationToDto(cancellationFromDto(result));
  } catch {
    throw IdempotencyError.recordIncomplete("cancel-movement");
  }
}

export function replayReconciliation(result: unknown): ReconciliationDto {
  try {
    return reconciliationToDto(reconciliationFromDto(result));
  } catch {
    throw IdempotencyError.recordIncomplete("reconcile-movement");
  }
}

function replayAccountFor(operation: string, result: unknown): AccountDto {
  try {
    return accountToDto(accountFromDto(result));
  } catch {
    throw IdempotencyError.recordIncomplete(operation);
  }
}
