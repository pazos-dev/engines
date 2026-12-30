import { Currency } from "@pazos-dev/money";
import type { Money } from "@pazos-dev/money";
import { DateRules, MoneyRules, TextRules } from "../../../shared/index.js";
import { AllocationError } from "../errors.js";

export const OBLIGATION_DIRECTIONS = Object.freeze(["receivable", "payable"] as const);
export type ObligationDirection = (typeof OBLIGATION_DIRECTIONS)[number];

/** Props de la foto de una obligacion de Billing; sus ids son opacos y no se interpretan. */
export interface ObligationSnapshotProps {
  readonly id: string;
  readonly partyId: string;
  readonly direction: ObligationDirection;
  readonly documentId?: string | null | undefined;
  readonly installmentId?: string | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly noteId?: string | null | undefined;
  readonly obligationAmount: Money;
  readonly currency?: Currency | undefined;
}

/**
 * Foto inmutable de la obligacion de Billing al momento de imputar.
 *
 * Trae la direccion (receivable o payable), el monto bruto de la obligacion antes de las
 * imputaciones de Treasury y la moneda que Treasury no calcula; los ids de documento, cuota,
 * vencimiento y nota son opacos. La imputacion no lee Billing ni guarda un saldo propio.
 */
export class ObligationSnapshot {
  readonly id: string;
  readonly partyId: string;
  readonly direction: ObligationDirection;
  readonly documentId: string | null;
  readonly installmentId: string | null;
  readonly dueDate: string | null;
  readonly noteId: string | null;
  readonly obligationAmount: Money;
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
    const direction = parseDirection(props.direction);
    if (!MoneyRules.isNonNegativeMoney(props.obligationAmount)) {
      throw AllocationError.invalidObligationAmount();
    }
    const currency = props.currency ?? props.obligationAmount.currency;
    if (!(currency instanceof Currency) || !currency.equals(props.obligationAmount.currency)) {
      throw AllocationError.invalidObligationCurrency();
    }

    this.id = props.id;
    this.partyId = props.partyId;
    this.direction = direction;
    this.documentId = optionalId(props.documentId, () =>
      AllocationError.invalidObligationDocumentId(),
    );
    this.installmentId = optionalId(props.installmentId, () =>
      AllocationError.invalidObligationInstallmentId(),
    );
    this.dueDate = optionalDate(props.dueDate);
    this.noteId = optionalId(props.noteId, () => AllocationError.invalidObligationNoteId());
    this.obligationAmount = props.obligationAmount;
    this.currency = currency;
    Object.freeze(this);
  }

  equals(other: ObligationSnapshot): boolean {
    return (
      other instanceof ObligationSnapshot &&
      this.id === other.id &&
      this.partyId === other.partyId &&
      this.documentId === other.documentId &&
      this.installmentId === other.installmentId &&
      this.dueDate === other.dueDate &&
      this.noteId === other.noteId &&
      this.direction === other.direction &&
      this.obligationAmount.equals(other.obligationAmount) &&
      this.currency.equals(other.currency)
    );
  }
}

function parseDirection(value: unknown): ObligationDirection {
  for (const direction of OBLIGATION_DIRECTIONS) {
    if (direction === value) {
      return direction;
    }
  }
  throw AllocationError.invalidObligationDirection();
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
