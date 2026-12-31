import type { ExchangeRate } from "@pazos-dev/money";
import type { Money } from "@pazos-dev/money";
import { Payment, PaymentId } from "../payment/index.js";
import { Receipt, ReceiptId } from "../receipt/index.js";
import type { CreateAllocationDto, AllocationContext } from "./dto.js";
import { AllocationError } from "./errors.js";
import { AllocationRules, type AllocationSourceKind } from "./rules.js";
import { AllocationId } from "./value-objects/allocation-id.js";
import { ObligationSnapshot } from "./value-objects/obligation-snapshot.js";

/**
 * Imputacion inmutable de un pago o cobro, o del anticipo que forma, a una obligacion opaca de
 * Billing. `sourceKind` y su id nombrado dicen de que movimiento sale el disponible.
 *
 * `amount` descuenta el disponible del pago o cobro en su moneda; `appliedAmount` acredita la
 * obligacion en la moneda de ella. Si las monedas difieren, la conversion ocurre al imputar y la
 * tasa queda congelada en el registro para que leerla no la vuelva a convertir (DT4).
 */
export class Allocation {
  readonly id: AllocationId;
  readonly sourceKind: AllocationSourceKind;
  readonly paymentId: PaymentId | null;
  readonly receiptId: ReceiptId | null;
  readonly date: string;
  readonly amount: Money;
  readonly appliedAmount: Money;
  readonly exchangeRate: ExchangeRate | null;
  readonly obligation: ObligationSnapshot;

  constructor(dto: CreateAllocationDto, context: AllocationContext) {
    const hasPaymentId = dto.paymentId !== undefined && dto.paymentId !== null;
    const hasReceiptId = dto.receiptId !== undefined && dto.receiptId !== null;
    const sourceKind = AllocationRules.sourceKind(hasPaymentId, hasReceiptId);

    const hasPayment = context.payment !== undefined && context.payment !== null;
    const hasReceipt = context.receipt !== undefined && context.receipt !== null;
    if (hasPayment && hasReceipt) {
      throw AllocationError.ambiguousSource(
        "allocation context cannot carry both a payment and a receipt",
      );
    }
    if (!hasPayment && !hasReceipt) {
      throw AllocationError.missingSource("allocation context requires a payment or a receipt");
    }

    const id = new AllocationId(dto.id);
    const date = AllocationRules.date(dto.date);
    const amount = AllocationRules.amount(dto.amount);
    const obligation =
      dto.obligation instanceof ObligationSnapshot
        ? dto.obligation
        : new ObligationSnapshot(dto.obligation);
    const exchangeRate = AllocationRules.exchangeRate(dto.exchangeRate);
    const allocations = context.allocations ?? [];
    const cancellations = context.cancellations ?? [];

    let paymentId: PaymentId | null = null;
    let receiptId: ReceiptId | null = null;

    if (sourceKind === "payment") {
      const payment = context.payment;
      if (!(payment instanceof Payment)) {
        throw hasReceipt
          ? AllocationError.sourceKindMismatch("payment", "receipt")
          : AllocationError.invalidPayment();
      }
      const parsedPaymentId = new PaymentId(AllocationRules.paymentId(dto.paymentId));
      if (!parsedPaymentId.equals(payment.id)) {
        throw AllocationError.paymentIdMismatch(parsedPaymentId.value, payment.id.value);
      }
      if (payment.isCancelled(cancellations)) {
        throw AllocationError.paymentCancelled(payment.id.value);
      }
      if (!amount.currency.equals(payment.currency)) {
        throw AllocationError.paymentCurrencyMismatch();
      }
      if (payment.partyId !== obligation.partyId) {
        throw AllocationError.partyMismatch(payment.partyId, obligation.partyId);
      }
      const available = payment.availableAmount(allocations, cancellations);
      if (amount.compare(available) > 0) {
        throw AllocationError.exceedsPaymentAvailability(
          payment.id.value,
          available.toDecimal(),
          amount.toDecimal(),
        );
      }
      paymentId = parsedPaymentId;
    } else {
      const receipt = context.receipt;
      if (!(receipt instanceof Receipt)) {
        throw hasPayment
          ? AllocationError.sourceKindMismatch("receipt", "payment")
          : AllocationError.invalidReceipt();
      }
      const parsedReceiptId = new ReceiptId(AllocationRules.receiptId(dto.receiptId));
      if (!parsedReceiptId.equals(receipt.id)) {
        throw AllocationError.receiptIdMismatch(parsedReceiptId.value, receipt.id.value);
      }
      if (receipt.isCancelled(cancellations)) {
        throw AllocationError.receiptCancelled(receipt.id.value);
      }
      if (!amount.currency.equals(receipt.currency)) {
        throw AllocationError.receiptCurrencyMismatch();
      }
      if (receipt.partyId !== obligation.partyId) {
        throw AllocationError.partyMismatch(receipt.partyId, obligation.partyId);
      }
      const available = receipt.availableAmount(allocations, cancellations);
      if (amount.compare(available) > 0) {
        throw AllocationError.exceedsReceiptAvailability(
          receipt.id.value,
          available.toDecimal(),
          amount.toDecimal(),
        );
      }
      receiptId = parsedReceiptId;
    }

    const conversion = AllocationRules.resolveConversion(amount, obligation, exchangeRate);
    if (conversion.appliedAmount.compare(obligation.outstandingBalance) > 0) {
      throw AllocationError.exceedsObligationBalance(
        obligation.id,
        obligation.outstandingBalance.toDecimal(),
        conversion.appliedAmount.toDecimal(),
      );
    }

    this.id = id;
    this.sourceKind = sourceKind;
    this.paymentId = paymentId;
    this.receiptId = receiptId;
    this.date = date;
    this.amount = amount;
    this.appliedAmount = conversion.appliedAmount;
    this.exchangeRate = conversion.exchangeRate;
    this.obligation = obligation;
    Object.freeze(this);
  }

  equals(other: Allocation): boolean {
    return other instanceof Allocation && this.id.equals(other.id);
  }
}
