import { Currency, Money } from "@pazos-dev/money";
import {
  Account,
  AccountError,
  AllocationError,
  AllocationId,
  Cancellation,
  CancellationError,
  DateRules,
  Payment,
  PaymentError,
  PaymentId,
  Receipt,
  ReceiptError,
  ReceiptId,
  Reconciliation,
  ReconciliationError,
} from "../../domain/index.js";
import type { AllocationDto } from "./dto.js";
import {
  exchangeRateFromDto,
  freezeExchangeRateDto,
  moneyToDto,
  obligationFromDto,
  obligationToDto,
} from "./mappers.js";
import {
  fieldNullableText,
  fieldOptionalCurrency,
  fieldText,
  requireRecord,
} from "./mapper-support.js";

export function accountFromDto(value: unknown): Account {
  const record = requireRecord(value, () =>
    AccountError.invalidId("stored account DTO is invalid"),
  );
  return new Account({
    id: fieldText(record, "id", () => AccountError.invalidId()),
    kind: fieldText(record, "kind", () => AccountError.invalidKind()),
    currency: Currency.fromJSON(record["currency"]),
    state: fieldText(record, "state", () => AccountError.invalidState()),
    accountingReference: fieldNullableText(record, "accountingReference", () =>
      AccountError.invalidAccountingReference(),
    ),
  });
}

export function paymentFromDto(value: unknown): Payment {
  const record = requireRecord(value, () =>
    PaymentError.invalidId("stored payment DTO is invalid"),
  );
  return new Payment({
    id: fieldText(record, "id", () => PaymentError.invalidId()),
    partyId: fieldText(record, "partyId", () => PaymentError.invalidPartyId()),
    accountId: fieldNullableText(record, "accountId", () => PaymentError.invalidAccountId()),
    method: fieldText(record, "method", () => PaymentError.invalidMethod()),
    date: fieldText(record, "date", () => PaymentError.invalidDate()),
    amount: Money.fromJSON(record["amount"]),
    currency: fieldOptionalCurrency(record, "currency", () => PaymentError.invalidCurrency()),
    externalReference: fieldNullableText(record, "externalReference", () =>
      PaymentError.invalidReference(),
    ),
    state: fieldText(record, "state", () => PaymentError.invalidState()),
    idempotencyKey: fieldText(record, "idempotencyKey", () => PaymentError.invalidIdempotencyKey()),
  });
}

export function receiptFromDto(value: unknown): Receipt {
  const record = requireRecord(value, () =>
    ReceiptError.invalidId("stored receipt DTO is invalid"),
  );
  return new Receipt({
    id: fieldText(record, "id", () => ReceiptError.invalidId()),
    partyId: fieldText(record, "partyId", () => ReceiptError.invalidPartyId()),
    accountId: fieldNullableText(record, "accountId", () => ReceiptError.invalidAccountId()),
    method: fieldText(record, "method", () => ReceiptError.invalidMethod()),
    date: fieldText(record, "date", () => ReceiptError.invalidDate()),
    amount: Money.fromJSON(record["amount"]),
    currency: fieldOptionalCurrency(record, "currency", () => ReceiptError.invalidCurrency()),
    externalReference: fieldNullableText(record, "externalReference", () =>
      ReceiptError.invalidReference(),
    ),
    state: fieldText(record, "state", () => ReceiptError.invalidState()),
    idempotencyKey: fieldText(record, "idempotencyKey", () => ReceiptError.invalidIdempotencyKey()),
  });
}

export function allocationDtoFrom(value: unknown): AllocationDto {
  const record = requireRecord(value, () =>
    AllocationError.invalidId("stored allocation DTO is invalid"),
  );
  const id = new AllocationId(fieldText(record, "id", () => AllocationError.invalidId())).value;
  const idempotencyKey = fieldText(record, "idempotencyKey", () =>
    AllocationError.invalidIdempotencyKey(),
  );
  const sourceKindValue = fieldText(record, "sourceKind", () =>
    AllocationError.invalidId("stored allocation sourceKind is invalid"),
  );
  if (sourceKindValue !== "payment" && sourceKindValue !== "receipt") {
    throw AllocationError.invalidId("stored allocation sourceKind is invalid");
  }
  const paymentId = fieldNullableText(record, "paymentId", () =>
    AllocationError.invalidPaymentId(),
  );
  const receiptId = fieldNullableText(record, "receiptId", () =>
    AllocationError.invalidReceiptId(),
  );
  const parsedPaymentId = paymentId === null ? null : new PaymentId(paymentId).value;
  const parsedReceiptId = receiptId === null ? null : new ReceiptId(receiptId).value;
  const date = fieldText(record, "date", () => AllocationError.invalidDate());
  if (!DateRules.isIsoDate(date)) throw AllocationError.invalidDate();
  const amount = Money.fromJSON(record["amount"]);
  const appliedAmount = Money.fromJSON(record["appliedAmount"]);
  const exchangeRateValue = record["exchangeRate"];
  const exchangeRate =
    exchangeRateValue === undefined || exchangeRateValue === null
      ? null
      : exchangeRateFromDto(exchangeRateValue);
  const obligation = obligationFromDto(record["obligation"]);
  return Object.freeze({
    id,
    idempotencyKey,
    sourceKind: sourceKindValue,
    paymentId: parsedPaymentId,
    receiptId: parsedReceiptId,
    date,
    amount: moneyToDto(amount),
    appliedAmount: moneyToDto(appliedAmount),
    exchangeRate: exchangeRate === null ? null : freezeExchangeRateDto(exchangeRate.toJSON()),
    obligation: obligationToDto(obligation),
  });
}

export function cancellationFromDto(value: unknown): Cancellation {
  const record = requireRecord(value, () =>
    CancellationError.invalidId("stored cancellation DTO is invalid"),
  );
  return new Cancellation({
    id: fieldText(record, "id", () => CancellationError.invalidId()),
    targetKind: fieldText(record, "targetKind", () => CancellationError.invalidTargetKind()),
    targetId: fieldText(record, "targetId", () => CancellationError.invalidTargetId()),
    reason: fieldText(record, "reason", () => CancellationError.invalidReason()),
    date: fieldText(record, "date", () => CancellationError.invalidDate()),
    amount: Money.fromJSON(record["amount"]),
  });
}

export function reconciliationFromDto(value: unknown): Reconciliation {
  const record = requireRecord(value, () =>
    ReconciliationError.invalidId("stored reconciliation DTO is invalid"),
  );
  return new Reconciliation({
    id: fieldText(record, "id", () => ReconciliationError.invalidId()),
    targetKind: fieldText(record, "targetKind", () => ReconciliationError.invalidTargetKind()),
    targetId: fieldText(record, "targetId", () => ReconciliationError.invalidTargetId()),
    date: fieldText(record, "date", () => ReconciliationError.invalidDate()),
    statementReference: fieldNullableText(record, "statementReference", () =>
      ReconciliationError.invalidStatementReference(),
    ),
  });
}
