import assert from "node:assert/strict";

import { amount } from "./fixtures.mjs";
import {
  createNoteEnvironment,
  issueCreditNote,
  issueDebitNote,
  issuedPurchaseInvoice,
  issuedSaleInvoice,
  noteInput,
  registerSaleNoteSeries,
} from "./notes-fixtures.mjs";

export const FULL_ACCOUNTS = {
  "accounts-receivable": "acc-ar",
  "sales-revenue": "acc-sales",
  "output-tax": "acc-output-tax",
  "accounts-payable": "acc-ap",
  "purchase-cost": "acc-purchase-cost",
  "input-tax": "acc-input-tax",
};

export function postingMessages(invoicing) {
  return invoicing.outboxMessages.filter(
    (message) => message.topic === "billing.posting-requested",
  );
}

export function amountsByRoleSide(job) {
  const result = {};
  for (const line of job.lines) {
    const key = `${line.side}:${line.role}`;
    result[key] = (result[key] ?? 0n) + line.amount.minorUnits;
  }
  return result;
}

export function assertBalanced(job) {
  let debit = 0n;
  let credit = 0n;
  for (const line of job.lines) {
    assert.ok(line.amount.minorUnits > 0n);
    assert.equal(line.amount.currency.code, job.currency.code);
    if (line.side === "debit") debit += line.amount.minorUnits;
    else credit += line.amount.minorUnits;
  }
  assert.equal(debit, credit, `${job.documentKind} ${job.factId} must balance`);
  assert.equal(job.status, "pending");
  assert.equal(job.attempts, 0);
  assert.equal(job.entryId, null);
}

export async function issueAllSix() {
  const env = createNoteEnvironment();
  const saleInvoice = await issuedSaleInvoice(env, { invoiceId: "inv-1", saleId: "sale-1" });
  const purchaseInvoice = await issuedPurchaseInvoice(env, {
    invoiceId: "pinv-1",
    purchaseId: "purchase-1",
  });
  await registerSaleNoteSeries(env, { id: "credit-series", documentType: "sale-credit-note" });
  const saleCredit = await issueCreditNote(
    env,
    noteInput({
      id: "cn-s-1",
      invoiceId: "inv-1",
      seriesId: "credit-series",
      amount: amount("5.00"),
      idempotencyKey: "cn-s-key",
    }),
  );
  const saleDebit = await issueDebitNote(
    env,
    noteInput({
      id: "dn-s-1",
      invoiceId: "inv-1",
      amount: amount("2.00"),
      idempotencyKey: "dn-s-key",
    }),
  );
  const purchaseCredit = await issueCreditNote(
    env,
    noteInput({
      id: "cn-p-1",
      invoiceId: "pinv-1",
      amount: amount("12.30"),
      idempotencyKey: "cn-p-key",
    }),
  );
  const purchaseDebit = await issueDebitNote(
    env,
    noteInput({
      id: "dn-p-1",
      invoiceId: "pinv-1",
      amount: amount("20.00"),
      idempotencyKey: "dn-p-key",
    }),
  );
  return {
    env,
    saleInvoice,
    purchaseInvoice,
    saleCredit,
    saleDebit,
    purchaseCredit,
    purchaseDebit,
  };
}
