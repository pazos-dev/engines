import { Account, CompanyScope } from "../../domain/index.js";
import {
  accountFingerprint,
  closeAccountFingerprint,
  parseAccountInput,
  parseCloseAccountInput,
} from "./command-inputs.js";
import {
  claimIdempotency,
  closedAccountReplay,
  completeIdempotency,
  replayAccount,
} from "./command-support.js";
import type {
  CloseAccountDto,
  CloseAccountResult,
  RegisterAccountDto,
  RegisterAccountResult,
} from "./dto.js";
import { SettlementApplicationError } from "./errors.js";
import { accountToDto } from "./mappers.js";
import { buildAccountClosedMessage, buildAccountRegisteredMessage } from "./outbox.js";
import type { SettlementUnitOfWork } from "./ports.js";

export async function registerAccountOperation(
  unitOfWork: SettlementUnitOfWork,
  scope: CompanyScope,
  dto: RegisterAccountDto,
): Promise<RegisterAccountResult> {
  const authorized = CompanyScope.from(scope);
  const input = parseAccountInput(dto);
  return unitOfWork.run(authorized, async (tx) => {
    const operation = "register-account";
    const claim = await claimIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      accountFingerprint(input),
    );
    if (claim.status === "replayed") {
      return Object.freeze({
        status: "alreadyRecorded" as const,
        account: replayAccount(claim.result),
      });
    }

    const account = new Account({
      id: tx.idGenerator.newId(),
      kind: input.kind,
      currency: input.currency,
      accountingReference: input.accountingReference,
    });
    const insertion = await tx.accounts.insert(account);
    if (insertion.status === "idTaken") {
      throw SettlementApplicationError.idTaken("account", account.id.value);
    }

    const result = accountToDto(account);
    await tx.outbox.enqueue(buildAccountRegisteredMessage(authorized, account));
    await completeIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      claim.claimId,
      account.id.value,
      result,
    );
    return Object.freeze({ status: "created" as const, account: result });
  });
}

export async function closeAccountOperation(
  unitOfWork: SettlementUnitOfWork,
  scope: CompanyScope,
  dto: CloseAccountDto,
): Promise<CloseAccountResult> {
  const authorized = CompanyScope.from(scope);
  const input = parseCloseAccountInput(dto);
  return unitOfWork.run(authorized, async (tx) => {
    const operation = "close-account";
    const claim = await claimIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      closeAccountFingerprint(input),
    );
    if (claim.status === "replayed") {
      return Object.freeze({
        status: "alreadyRecorded" as const,
        account: closedAccountReplay(claim.result),
      });
    }

    const account = await tx.accounts.findById(input.accountId);
    if (account === null) {
      throw SettlementApplicationError.targetNotFound("account", input.accountId.value);
    }
    const closed = account.close();
    const updated = await tx.accounts.update(closed);
    if (!updated) {
      throw SettlementApplicationError.targetNotFound("account", input.accountId.value);
    }

    const result = accountToDto(closed);
    await tx.outbox.enqueue(buildAccountClosedMessage(authorized, closed));
    await completeIdempotency(
      tx,
      operation,
      input.idempotencyKey,
      claim.claimId,
      closed.id.value,
      result,
    );
    return Object.freeze({ status: "created" as const, account: result });
  });
}
