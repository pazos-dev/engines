import { Payment, Receipt } from "@pazos-dev/treasury-core";

import { decodeCurrency, decodeDateText, decodeMoney } from "./row-helpers.js";

export const PAYMENT_COLUMNS = `company_id, id, party_id, account_id, method, date::text as date,
  amount_minor::text as amount_minor, currency_code, currency_scale, external_reference, state,
  idempotency_key`;

export const RECEIPT_COLUMNS = `company_id, id, party_id, account_id, method, date::text as date,
  amount_minor::text as amount_minor, currency_code, currency_scale, external_reference, state,
  idempotency_key`;

export interface MovementRow {
  readonly company_id: string;
  readonly id: string;
  readonly party_id: string;
  readonly account_id: string | null;
  readonly method: string;
  readonly date: string;
  readonly amount_minor: string;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly external_reference: string | null;
  readonly state: string;
  readonly idempotency_key: string;
}

export function paymentFromRow(row: MovementRow): Payment {
  return new Payment({
    id: row.id,
    partyId: row.party_id,
    accountId: row.account_id,
    method: row.method,
    date: decodeDateText(row.date, "payments.date"),
    amount: decodeMoney(row.amount_minor, row.currency_code, row.currency_scale, "payments.amount"),
    currency: decodeCurrency(row.currency_code, row.currency_scale, "payments.currency"),
    externalReference: row.external_reference,
    state: row.state,
    idempotencyKey: row.idempotency_key,
  });
}

export function receiptFromRow(row: MovementRow): Receipt {
  return new Receipt({
    id: row.id,
    partyId: row.party_id,
    accountId: row.account_id,
    method: row.method,
    date: decodeDateText(row.date, "receipts.date"),
    amount: decodeMoney(row.amount_minor, row.currency_code, row.currency_scale, "receipts.amount"),
    currency: decodeCurrency(row.currency_code, row.currency_scale, "receipts.currency"),
    externalReference: row.external_reference,
    state: row.state,
    idempotencyKey: row.idempotency_key,
  });
}
