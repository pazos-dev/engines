import type { Money } from "@pazos-dev/money";
import {
  AccountError,
  AccountId,
  CompanyScope,
  IdempotencyError,
  Payment,
  Receipt,
} from "../../domain/index.js";
import { movementFingerprint, parseMovementInput, sameMovementRecord } from "./command-inputs.js";
import {
  claimIdempotency,
  completeIdempotency,
  replayPayment,
  replayReceipt,
} from "./command-support.js";
import type {
  RegisterPaymentDto,
  RegisterPaymentResult,
  RegisterReceiptDto,
  RegisterReceiptResult,
} from "./dto.js";
import { SettlementApplicationError } from "./errors.js";
import { paymentToDto, receiptToDto } from "./mappers.js";
import { buildMovementRegisteredMessage } from "./outbox.js";
import type { SettlementTransaction, SettlementUnitOfWork } from "./ports.js";

export async function registerPaymentOperation(
  unitOfWork: SettlementUnitOfWork,
  scope: CompanyScope,
  dto: RegisterPaymentDto,
): Promise<RegisterPaymentResult> {
  const authorized = CompanyScope.from(scope);
  const input = parseMovementInput(dto, "payment");
  return unitOfWork.run(authorized, async (tx) => {
    const operation = "register-payment";
    const claim = await claimIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      movementFingerprint(input),
    );
    if (claim.status === "replayed") {
      return Object.freeze({
        status: "alreadyRecorded" as const,
        payment: replayPayment(claim.result),
      });
    }

    await assertMovementAccount(tx, input.accountId, input.amount);
    const payment = new Payment({
      id: tx.idGenerator.newId(),
      partyId: input.partyId,
      accountId: input.accountId,
      method: input.method,
      date: input.date,
      amount: input.amount,
      currency: input.currency,
      externalReference: input.externalReference,
      idempotencyKey: input.idempotencyKey,
    });
    const insertion = await tx.payments.insert(payment);
    if (insertion.status === "idTaken") {
      throw SettlementApplicationError.idTaken("payment", payment.id.value);
    }
    if (insertion.status === "alreadyRecorded") {
      if (!sameMovementRecord(insertion.payment, payment)) {
        throw IdempotencyError.keyConflict(operation);
      }
      const existing = paymentToDto(insertion.payment);
      await completeIdempotency(
        tx,
        operation,
        input.idempotencyKey,
        claim.claimId,
        insertion.payment.id.value,
        existing,
      );
      return Object.freeze({ status: "alreadyRecorded" as const, payment: existing });
    }

    const result = paymentToDto(payment);
    await tx.outbox.enqueue(buildMovementRegisteredMessage(authorized, "payment", payment));
    await completeIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      claim.claimId,
      payment.id.value,
      result,
    );
    return Object.freeze({ status: "created" as const, payment: result });
  });
}

export async function registerReceiptOperation(
  unitOfWork: SettlementUnitOfWork,
  scope: CompanyScope,
  dto: RegisterReceiptDto,
): Promise<RegisterReceiptResult> {
  const authorized = CompanyScope.from(scope);
  const input = parseMovementInput(dto, "receipt");
  return unitOfWork.run(authorized, async (tx) => {
    const operation = "register-receipt";
    const claim = await claimIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      movementFingerprint(input),
    );
    if (claim.status === "replayed") {
      return Object.freeze({
        status: "alreadyRecorded" as const,
        receipt: replayReceipt(claim.result),
      });
    }

    await assertMovementAccount(tx, input.accountId, input.amount);
    const receipt = new Receipt({
      id: tx.idGenerator.newId(),
      partyId: input.partyId,
      accountId: input.accountId,
      method: input.method,
      date: input.date,
      amount: input.amount,
      currency: input.currency,
      externalReference: input.externalReference,
      idempotencyKey: input.idempotencyKey,
    });
    const insertion = await tx.receipts.insert(receipt);
    if (insertion.status === "idTaken") {
      throw SettlementApplicationError.idTaken("receipt", receipt.id.value);
    }
    if (insertion.status === "alreadyRecorded") {
      if (!sameMovementRecord(insertion.receipt, receipt)) {
        throw IdempotencyError.keyConflict(operation);
      }
      const existing = receiptToDto(insertion.receipt);
      await completeIdempotency(
        tx,
        operation,
        input.idempotencyKey,
        claim.claimId,
        insertion.receipt.id.value,
        existing,
      );
      return Object.freeze({ status: "alreadyRecorded" as const, receipt: existing });
    }

    const result = receiptToDto(receipt);
    await tx.outbox.enqueue(buildMovementRegisteredMessage(authorized, "receipt", receipt));
    await completeIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      claim.claimId,
      receipt.id.value,
      result,
    );
    return Object.freeze({ status: "created" as const, receipt: result });
  });
}

async function assertMovementAccount(
  tx: SettlementTransaction,
  accountId: string | null,
  amount: Money,
): Promise<void> {
  if (accountId === null) {
    return;
  }
  const account = await tx.accounts.findById(new AccountId(accountId));
  if (account === null) {
    throw SettlementApplicationError.targetNotFound("account", accountId);
  }
  if (account.state === "closed") {
    throw AccountError.closed(account.id.value);
  }
  if (!account.currency.equals(amount.currency)) {
    throw AccountError.currencyMismatch(
      account.id.value,
      account.currency.code,
      amount.currency.code,
    );
  }
}
