import { Money } from "@pazos-dev/money";
import type { Currency } from "@pazos-dev/money";

import { isIsoDate } from "../shared/rules/iso-date.js";
import { ObligationError } from "./errors.js";

export type ObligationDirection = "receivable" | "payable";
export type ObligationKind = "invoice";

const MAX_BIGINT = 9_223_372_036_854_775_807n;

export interface PaymentObligationProps {
  readonly id: string;
  readonly invoiceId: string;
  readonly direction: ObligationDirection;
  readonly partyId: string;
  readonly amount: Money;
  readonly dueDate: string;
  readonly kind?: ObligationKind | undefined;
  readonly sequence: number;
}

/** Obligacion economica inmutable originada por un comprobante emitido. */
export class PaymentObligation {
  readonly id: string;
  readonly invoiceId: string;
  readonly direction: ObligationDirection;
  readonly partyId: string;
  readonly currency: Currency;
  readonly amount: Money;
  readonly dueDate: string;
  readonly kind: ObligationKind;
  readonly sequence: number;

  constructor(props: PaymentObligationProps) {
    if (typeof props !== "object" || props === null) {
      throw ObligationError.invalidId("obligation props must be an object");
    }
    const invoiceId = requireText(props.invoiceId, () => ObligationError.invalidInvoiceId());
    const sequence = props.sequence;
    if (typeof sequence !== "number" || !Number.isInteger(sequence) || sequence < 1) {
      throw ObligationError.invalidSequence();
    }
    const expectedId = `${invoiceId}#${String(sequence)}`;
    const id = requireText(props.id, () =>
      ObligationError.invalidId("id must be a non-empty string"),
    );
    if (id !== expectedId) {
      throw ObligationError.invalidId(`id must be ${expectedId}`);
    }
    if (props.direction !== "receivable" && props.direction !== "payable") {
      throw ObligationError.invalidDirection(props.direction);
    }
    const partyId = requireText(props.partyId, () => ObligationError.invalidPartyId());
    if (!(props.amount instanceof Money)) {
      throw ObligationError.invalidAmount("amount must be a Money");
    }
    if (props.amount.minorUnits <= 0n || props.amount.minorUnits > MAX_BIGINT) {
      throw ObligationError.invalidAmount("amount must be a positive BIGINT amount");
    }
    if (!isIsoDate(props.dueDate)) {
      throw ObligationError.invalidDueDate("dueDate must be a valid YYYY-MM-DD date");
    }
    const kind = props.kind ?? "invoice";
    if (kind !== "invoice") {
      throw ObligationError.invalidKind(kind);
    }

    this.id = id;
    this.invoiceId = invoiceId;
    this.direction = props.direction;
    this.partyId = partyId;
    this.currency = props.amount.currency;
    this.amount = props.amount;
    this.dueDate = props.dueDate;
    this.kind = kind;
    this.sequence = sequence;
    Object.freeze(this);
  }
}

function requireText(value: unknown, create: () => ObligationError): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw create();
  }
  return value.trim();
}
