import assert from "node:assert/strict";
import test from "node:test";

import { OutboxError } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  issueCreditNote,
  issuedSaleInvoice,
  noteInput,
  registerNoteSeries,
} from "./support/notes.mjs";
import { money } from "./support/sales.mjs";

test("notes postgres: outbox failure rolls back note, number, accumulator and obligations", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await issuedSaleInvoice(db, a, { invoiceId: "inv-1", saleId: "sale-1" });
    await registerNoteSeries(db, a, {
      id: "credit-series",
      documentType: "sale-credit-note",
      seriesCode: "NC",
      numbering: "internal",
      rangeFrom: 1,
      rangeTo: 2,
    });
    await db.unitOfWork.run(a, () =>
      db.outbox.enqueue({
        id: "credit-note-issued:cn-blocked",
        topic: "billing.credit-note-issued",
        aggregateId: "cn-blocked",
        idempotencyKey: "credit-note:cn-blocked:issued",
        payload: { payloadVersion: 1, blocker: true },
      }),
    );
    await assert.rejects(
      () =>
        issueCreditNote(
          db,
          a,
          noteInput({
            id: "cn-blocked",
            invoiceId: "inv-1",
            seriesId: "credit-series",
            amount: money("5.00"),
            idempotencyKey: "cn-blocked-key",
          }),
        ),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
    );
    const counts = await admin.query(
      `select
         (select count(*)::int from billing.notes where id = 'cn-blocked') as notes,
         (select count(*)::int from billing.note_lines where note_id = 'cn-blocked') as lines,
         (select count(*)::int from billing.invoice_line_credit_totals) as credits,
         (select count(*)::int from billing.payment_obligations where note_id = 'cn-blocked') as obligations,
         (select count(*)::int from billing.idempotency_keys
           where operation = 'issue-credit-note') as keys,
         (select count(*)::int from billing.posting_jobs where fact_id = 'sale-credit-note:cn-blocked') as jobs,
         (select next_number from billing.document_series where id = 'credit-series') as next_number`,
    );
    assert.deepEqual(counts.rows[0], {
      notes: 0,
      lines: 0,
      credits: 0,
      obligations: 0,
      keys: 0,
      jobs: 0,
      next_number: 1,
    });
  });
});
