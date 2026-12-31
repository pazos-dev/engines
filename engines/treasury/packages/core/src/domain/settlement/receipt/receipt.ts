import type { Currency, Money } from "@pazos-dev/money";
import { AccountId } from "../account/index.js";
import type { Allocation } from "../allocation/index.js";
import type { Cancellation } from "../cancellation/index.js";
import type { PaymentMethod } from "../payment-method.js";
import type { CreateReceiptDto } from "./dto.js";
import { ReceiptRules, type ReceiptState } from "./rules.js";
import { ReceiptId } from "./value-objects/receipt-id.js";

/** Cobro inmutable con contraparte opaca, medio, fecha, importe `Money` y clave idempotente. */
export class Receipt {
  readonly id: ReceiptId;
  readonly partyId: string;
  readonly accountId: AccountId | null;
  readonly method: PaymentMethod;
  readonly date: string;
  readonly amount: Money;
  readonly currency: Currency;
  readonly externalReference: string | null;
  readonly state: ReceiptState;
  readonly idempotencyKey: string;

  constructor(dto: CreateReceiptDto) {
    const accountId = ReceiptRules.accountId(dto.accountId);
    const amount = ReceiptRules.amount(dto.amount);

    this.id = new ReceiptId(dto.id);
    this.partyId = ReceiptRules.partyId(dto.partyId);
    this.accountId = accountId === null ? null : new AccountId(accountId);
    this.method = ReceiptRules.method(dto.method);
    this.date = ReceiptRules.date(dto.date);
    this.amount = amount;
    this.currency = ReceiptRules.currency(dto.currency, amount);
    this.externalReference = ReceiptRules.externalReference(dto.externalReference);
    this.state = ReceiptRules.state(dto.state);
    this.idempotencyKey = ReceiptRules.idempotencyKey(dto.idempotencyKey);
    Object.freeze(this);
  }

  isCancelled(cancellations: readonly Cancellation[] = []): boolean {
    return ReceiptRules.isCancelled(this, cancellations);
  }

  availableAmount(
    allocations: readonly Allocation[] = [],
    cancellations: readonly Cancellation[] = [],
  ): Money {
    return ReceiptRules.availableAmount(this, allocations, cancellations);
  }

  isAdvance(
    allocations: readonly Allocation[] = [],
    cancellations: readonly Cancellation[] = [],
  ): boolean {
    return this.availableAmount(allocations, cancellations).equals(this.amount);
  }

  equals(other: Receipt): boolean {
    return other instanceof Receipt && this.id.equals(other.id);
  }
}
