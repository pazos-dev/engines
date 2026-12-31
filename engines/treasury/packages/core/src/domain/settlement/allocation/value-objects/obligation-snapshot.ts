import { Currency } from "@pazos-dev/money";
import type { Money } from "@pazos-dev/money";
import { DateRules, MoneyRules, TextRules } from "../../../shared/index.js";
import { AllocationError } from "../errors.js";

/** Props de la foto de una obligacion de Billing; sus ids son opacos y no se interpretan. */
export interface ObligationSnapshotProps {
  readonly id: string;
  readonly partyId: string;
  readonly documentId?: string | null | undefined;
  readonly installmentId?: string | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly noteId?: string | null | undefined;
  readonly outstandingBalance: Money;
  readonly currency?: Currency | undefined;
}

/**
 * Foto inmutable de la obligacion de Billing al momento de imputar.
 *
 * Trae el saldo pendiente y la moneda que Treasury no calcula; los ids de documento, cuota,
 * vencimiento y nota son opacos. La imputacion no lee Billing ni guarda un saldo propio.
 */
export class ObligationSnapshot {
  readonly id: string;
  readonly partyId: string;
  readonly documentId: string | null;
  readonly installmentId: string | null;
  readonly dueDate: string | null;
  readonly noteId: string | null;
  readonly outstandingBalance: Money;
  readonly currency: Currency;

  constructor(props: ObligationSnapshotProps) {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw AllocationError.invalidObligation();
    }
    if (!TextRules.isNonEmptyText(props.id)) {
      throw AllocationError.invalidObligationId();
    }
    if (!TextRules.isNonEmptyText(props.partyId)) {
      throw AllocationError.invalidObligationPartyId();
    }
    if (!MoneyRules.isNonNegativeMoney(props.outstandingBalance)) {
      throw AllocationError.invalidObligationBalance();
    }
    const currency = props.currency ?? props.outstandingBalance.currency;
    if (!(currency instanceof Currency) || !currency.equals(props.outstandingBalance.currency)) {
      throw AllocationError.invalidObligationCurrency();
    }

    this.id = props.id;
    this.partyId = props.partyId;
    this.documentId = optionalId(props.documentId, () =>
      AllocationError.invalidObligationDocumentId(),
    );
    this.installmentId = optionalId(props.installmentId, () =>
      AllocationError.invalidObligationInstallmentId(),
    );
    this.dueDate = optionalDate(props.dueDate);
    this.noteId = optionalId(props.noteId, () => AllocationError.invalidObligationNoteId());
    this.outstandingBalance = props.outstandingBalance;
    this.currency = currency;
    Object.freeze(this);
  }

  equals(other: ObligationSnapshot): boolean {
    return (
      other instanceof ObligationSnapshot &&
      this.id === other.id &&
      this.partyId === other.partyId &&
      this.outstandingBalance.equals(other.outstandingBalance) &&
      this.currency.equals(other.currency)
    );
  }
}

function optionalId(value: unknown, create: () => AllocationError): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (!TextRules.isNonEmptyText(value)) {
    throw create();
  }
  return value;
}

function optionalDate(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (!DateRules.isIsoDate(value)) {
    throw AllocationError.invalidObligationDueDate();
  }
  return value;
}
