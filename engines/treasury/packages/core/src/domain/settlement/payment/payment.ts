import type { Currency, Money } from "@pazos-dev/money";
import { AccountId } from "../account/index.js";
import type { Allocation } from "../allocation/index.js";
import type { Cancellation } from "../cancellation/index.js";
import type { PaymentMethod } from "../payment-method.js";
import type { CreatePaymentDto } from "./dto.js";
import { PaymentRules, type PaymentState } from "./rules.js";
import { PaymentId } from "./value-objects/payment-id.js";

/**
 * Pago inmutable con contraparte opaca, medio, fecha, importe `Money` y clave idempotente (DT3).
 *
 * Sin imputacion es un anticipo: su disponible es el monto menos las imputaciones activas, y la
 * anulacion de una imputacion lo devuelve. El pago registrado nunca se edita.
 */
export class Payment {
  readonly id: PaymentId;
  readonly partyId: string;
  readonly accountId: AccountId | null;
  readonly method: PaymentMethod;
  readonly date: string;
  readonly amount: Money;
  readonly currency: Currency;
  readonly externalReference: string | null;
  readonly state: PaymentState;
  readonly idempotencyKey: string;

  constructor(dto: CreatePaymentDto) {
    const accountId = PaymentRules.accountId(dto.accountId);
    const amount = PaymentRules.amount(dto.amount);

    this.id = new PaymentId(dto.id);
    this.partyId = PaymentRules.partyId(dto.partyId);
    this.accountId = accountId === null ? null : new AccountId(accountId);
    this.method = PaymentRules.method(dto.method);
    this.date = PaymentRules.date(dto.date);
    this.amount = amount;
    this.currency = PaymentRules.currency(dto.currency, amount);
    this.externalReference = PaymentRules.externalReference(dto.externalReference);
    this.state = PaymentRules.state(dto.state);
    this.idempotencyKey = PaymentRules.idempotencyKey(dto.idempotencyKey);
    Object.freeze(this);
  }

  isCancelled(cancellations: readonly Cancellation[] = []): boolean {
    return PaymentRules.isCancelled(this, cancellations);
  }

  availableAmount(
    allocations: readonly Allocation[] = [],
    cancellations: readonly Cancellation[] = [],
  ): Money {
    return PaymentRules.availableAmount(this, allocations, cancellations);
  }

  isAdvance(
    allocations: readonly Allocation[] = [],
    cancellations: readonly Cancellation[] = [],
  ): boolean {
    return this.availableAmount(allocations, cancellations).equals(this.amount);
  }

  equals(other: Payment): boolean {
    return other instanceof Payment && this.id.equals(other.id);
  }
}
