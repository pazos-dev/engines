import { Money } from "@pazos-dev/money";
import type { Currency } from "@pazos-dev/money";

import { isIsoDate } from "../shared/rules/iso-date.js";
import { ObligationError } from "./errors.js";

export type ObligationDirection = "receivable" | "payable";
export type ObligationKind = "invoice" | "credit-note" | "debit-note";

const MAX_BIGINT = 9_223_372_036_854_775_807n;
const KINDS: readonly ObligationKind[] = ["invoice", "credit-note", "debit-note"];

export interface PaymentObligationProps {
  readonly id: string;
  readonly invoiceId?: string | null | undefined;
  readonly noteId?: string | null | undefined;
  readonly direction: ObligationDirection;
  readonly partyId: string;
  readonly amount: Money;
  readonly dueDate: string;
  readonly kind?: ObligationKind | undefined;
  readonly sequence: number;
}

/** Obligacion economica inmutable originada por un comprobante o una nota emitida. */
export class PaymentObligation {
  readonly id: string;
  readonly invoiceId: string | null;
  readonly noteId: string | null;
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
    const sequence = props.sequence;
    if (typeof sequence !== "number" || !Number.isInteger(sequence) || sequence < 1) {
      throw ObligationError.invalidSequence();
    }
    const kind = props.kind ?? "invoice";
    if (!KINDS.includes(kind)) {
      throw ObligationError.invalidKind(kind);
    }
    const invoiceId = optionalText(props.invoiceId, () => ObligationError.invalidInvoiceId());
    const noteId = optionalText(props.noteId, () => ObligationError.invalidNoteId());
    if (kind === "invoice") {
      if (invoiceId === null || noteId !== null) {
        throw ObligationError.invalidDocumentReference(
          "invoice obligations require invoiceId and no noteId",
        );
      }
    } else if (noteId === null || invoiceId !== null) {
      throw ObligationError.invalidDocumentReference(
        `${kind} obligations require noteId and no invoiceId`,
      );
    }
    const documentId = invoiceId ?? noteId;
    if (documentId === null) {
      throw ObligationError.invalidDocumentReference("obligation document reference is missing");
    }
    const expectedId = `${documentId}#${String(sequence)}`;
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

    this.id = id;
    this.invoiceId = invoiceId;
    this.noteId = noteId;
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

function optionalText(value: unknown, create: () => ObligationError): string | null {
  if (value === undefined || value === null) return null;
  return requireText(value, create);
}

function requireText(value: unknown, create: () => ObligationError): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw create();
  }
  return value.trim();
}
