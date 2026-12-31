import {
  Allocation,
  AllocationError,
  ExchangeRate,
  ObligationSnapshot,
  Payment,
} from "@pazos-dev/treasury-core";
import type { ObligationDirection, Receipt } from "@pazos-dev/treasury-core";

import { TreasuryPostgresError } from "../errors.js";
import { decodeDecimal } from "../persistence/index.js";
import {
  decodeCurrency,
  decodeDateText,
  decodeMoney,
  decodeNullableDateText,
  errorCode,
  errorMessage,
} from "./row-helpers.js";

export interface AllocationRow {
  readonly id: string;
  readonly idempotency_key: string;
  readonly source_kind: string;
  readonly payment_id: string | null;
  readonly receipt_id: string | null;
  readonly date: string;
  readonly amount_minor: string;
  readonly amount_currency_code: string;
  readonly amount_currency_scale: number;
  readonly applied_amount_minor: string;
  readonly applied_currency_code: string;
  readonly applied_currency_scale: number;
  readonly exchange_factor: string | null;
  readonly exchange_from_code: string | null;
  readonly exchange_from_scale: number | null;
  readonly exchange_to_code: string | null;
  readonly exchange_to_scale: number | null;
  readonly obligation_id: string;
  readonly obligation_party_id: string;
  readonly obligation_direction: string;
  readonly obligation_document_id: string | null;
  readonly obligation_installment_id: string | null;
  readonly obligation_due_date: string | null;
  readonly obligation_note_id: string | null;
  readonly obligation_amount_minor: string;
  readonly obligation_currency_code: string;
  readonly obligation_currency_scale: number;
}

export const ALLOCATION_COLUMNS = `id, idempotency_key, source_kind, payment_id, receipt_id,
  date::text as date, amount_minor::text as amount_minor, amount_currency_code,
  amount_currency_scale, applied_amount_minor::text as applied_amount_minor,
  applied_currency_code, applied_currency_scale, exchange_factor::text as exchange_factor,
  exchange_from_code, exchange_from_scale, exchange_to_code, exchange_to_scale,
  obligation_id, obligation_party_id, obligation_direction, obligation_document_id,
  obligation_installment_id, obligation_due_date::text as obligation_due_date,
  obligation_note_id, obligation_amount_minor::text as obligation_amount_minor,
  obligation_currency_code, obligation_currency_scale`;

/** Rehidrata la imputacion construyendo sus value objects y comparando el monto aplicado congelado. */
export function allocationFromStoredRow(row: AllocationRow, source: Payment | Receipt): Allocation {
  const obligation = new ObligationSnapshot({
    id: row.obligation_id,
    partyId: row.obligation_party_id,
    direction: decodeObligationDirection(
      row.obligation_direction,
      "allocations.obligation_direction",
    ),
    documentId: row.obligation_document_id,
    installmentId: row.obligation_installment_id,
    dueDate: decodeNullableDateText(row.obligation_due_date, "allocations.due_date"),
    noteId: row.obligation_note_id,
    obligationAmount: decodeMoney(
      row.obligation_amount_minor,
      row.obligation_currency_code,
      row.obligation_currency_scale,
      "allocations.obligation_amount",
    ),
    currency: decodeCurrency(
      row.obligation_currency_code,
      row.obligation_currency_scale,
      "allocations.obligation_currency",
    ),
  });
  const exchangeRate =
    row.exchange_factor === null
      ? null
      : ExchangeRate.create({
          from: decodeCurrency(
            row.exchange_from_code,
            row.exchange_from_scale,
            "allocations.exchange_from",
          ),
          to: decodeCurrency(
            row.exchange_to_code,
            row.exchange_to_scale,
            "allocations.exchange_to",
          ),
          factor: decodeDecimal(row.exchange_factor),
        });
  const appliedStored = decodeMoney(
    row.applied_amount_minor,
    row.applied_currency_code,
    row.applied_currency_scale,
    "allocations.applied_amount",
  );
  const allocation = new Allocation(
    {
      id: row.id,
      idempotencyKey: row.idempotency_key,
      ...(row.payment_id === null ? {} : { paymentId: row.payment_id }),
      ...(row.receipt_id === null ? {} : { receiptId: row.receipt_id }),
      date: decodeDateText(row.date, "allocations.date"),
      amount: decodeMoney(
        row.amount_minor,
        row.amount_currency_code,
        row.amount_currency_scale,
        "allocations.amount",
      ),
      obligation,
      exchangeRate,
    },
    source instanceof Payment ? { payment: source } : { receipt: source },
  );
  if (!allocation.appliedAmount.equals(appliedStored)) {
    throw TreasuryPostgresError.invalidRow(
      `allocation ${row.id} stored applied amount does not match its frozen rate`,
    );
  }
  return allocation;
}

/** Traduce las violaciones del trigger de tope de imputacion a los errores del dominio. */
export function translateAllocationInsertError(allocation: Allocation, error: unknown): never {
  const message = errorMessage(error);
  if (errorCode(error) === "23514" && message.includes("exceeds obligation balance")) {
    throw AllocationError.exceedsObligationBalance(
      allocation.obligation.id,
      allocation.obligation.obligationAmount.toDecimal(),
      allocation.appliedAmount.toDecimal(),
    );
  }
  if (errorCode(error) === "23514" && message.includes("exceeds payment amount")) {
    throw AllocationError.exceedsPaymentAvailability(
      allocation.paymentId?.value ?? "",
      "0",
      allocation.amount.toDecimal(),
    );
  }
  if (errorCode(error) === "23514" && message.includes("exceeds receipt amount")) {
    throw AllocationError.exceedsReceiptAvailability(
      allocation.receiptId?.value ?? "",
      "0",
      allocation.amount.toDecimal(),
    );
  }
  throw error;
}

function decodeObligationDirection(value: unknown, field: string): ObligationDirection {
  if (value === "receivable" || value === "payable") {
    return value;
  }
  throw TreasuryPostgresError.invalidStoredValue(field, "expected receivable or payable");
}
