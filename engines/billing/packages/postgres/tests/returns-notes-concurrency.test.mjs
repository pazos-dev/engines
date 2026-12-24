import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands, FulfillmentError, NoteError } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  issueCreditNote,
  issuedSaleInvoice,
  noteInput,
  registerNoteSeries,
} from "./support/notes.mjs";
import { dec, money } from "./support/sales.mjs";
import {
  createFakeStock,
  deliveredStockSale,
  returnContext,
  returnInput,
} from "./support/returns.mjs";

test("returns concurrency: concurrent customer returns cannot over-return", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const firstDb = databaseFor(app);
      const secondDb = databaseFor(app);
      const a = scope("company-a");
      const stock = createFakeStock();
      await deliveredStockSale(firstDb, a, stock, {
        id: "sale-concurrent",
        quantity: dec("3"),
        delivered: dec("3"),
      });
      const results = await Promise.allSettled([
        firstDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerReturn(
            returnContext(firstDb, stock),
            returnInput({
              id: "ret-a",
              saleId: "sale-concurrent",
              quantity: dec("2"),
            }),
          ),
        ),
        secondDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerReturn(
            returnContext(secondDb, stock),
            returnInput({
              id: "ret-b",
              saleId: "sale-concurrent",
              quantity: dec("2"),
            }),
          ),
        ),
      ]);
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0].reason instanceof FulfillmentError);
      assert.equal(rejected[0].reason.name, "OverReturnError");
      const counts = await admin.query(
        `select
           (select count(*)::int from billing.returns) as returns,
           (select count(*)::int from billing.return_lines) as lines,
           (select returned_quantity::text from billing.sale_line_return_totals
             where sale_id = 'sale-concurrent') as returned,
           (select count(*)::int from billing.outbox_message
             where topic = 'billing.return-completed') as outbox`,
      );
      assert.deepEqual(counts.rows[0], { returns: 1, lines: 1, returned: "2", outbox: 1 });
    },
    { appOptions: { max: 4 } },
  );
});

test("notes concurrency: concurrent credit notes cannot over-credit a line", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const firstDb = databaseFor(app);
      const secondDb = databaseFor(app);
      const a = scope("company-a");
      await issuedSaleInvoice(firstDb, a, { invoiceId: "inv-concurrent", saleId: "sale-1" });
      await registerNoteSeries(firstDb, a, {
        id: "credit-series",
        documentType: "sale-credit-note",
        seriesCode: "NC",
        numbering: "internal",
      });
      const results = await Promise.allSettled([
        issueCreditNote(
          firstDb,
          a,
          noteInput({
            id: "cn-a",
            invoiceId: "inv-concurrent",
            seriesId: "credit-series",
            amount: money("6.00"),
            idempotencyKey: "cn-a-key",
          }),
        ),
        issueCreditNote(
          secondDb,
          a,
          noteInput({
            id: "cn-b",
            invoiceId: "inv-concurrent",
            seriesId: "credit-series",
            amount: money("6.00"),
            idempotencyKey: "cn-b-key",
          }),
        ),
      ]);
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0].reason instanceof NoteError);
      assert.equal(rejected[0].reason.name, "NoteOverCreditError");
      const counts = await admin.query(
        `select
           (select count(*)::int from billing.notes) as notes,
           (select count(*)::int from billing.note_lines) as lines,
           (select credited_minor::text from billing.invoice_line_credit_totals
             where invoice_id = 'inv-concurrent') as credited,
           (select count(*)::int from billing.payment_obligations
             where kind = 'credit-note') as obligations,
           (select count(*)::int from billing.outbox_message
             where topic = 'billing.credit-note-issued') as messages,
           (select next_number from billing.document_series
             where id = 'credit-series') as next_number`,
      );
      assert.deepEqual(counts.rows[0], {
        notes: 1,
        lines: 1,
        credited: "600",
        obligations: 1,
        messages: 1,
        next_number: 2,
      });
    },
    { appOptions: { max: 4 } },
  );
});

test("notes concurrency: same idempotency key resolves one note without duplicate effects", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const firstDb = databaseFor(app);
      const secondDb = databaseFor(app);
      const a = scope("company-a");
      await issuedSaleInvoice(firstDb, a, { invoiceId: "inv-same", saleId: "sale-1" });
      await registerNoteSeries(firstDb, a, {
        id: "credit-series",
        documentType: "sale-credit-note",
        seriesCode: "NC",
        numbering: "internal",
      });
      const input = noteInput({
        id: "cn-same",
        invoiceId: "inv-same",
        seriesId: "credit-series",
        amount: money("5.00"),
        idempotencyKey: "cn-same-key",
      });
      const results = await Promise.all([
        issueCreditNote(firstDb, a, input),
        issueCreditNote(secondDb, a, input),
      ]);
      assert.equal(results[0].id, "cn-same");
      assert.equal(results[1].id, "cn-same");
      assert.equal(results[0].number, 1);
      assert.equal(results[1].number, 1);
      const counts = await admin.query(
        `select
           (select count(*)::int from billing.notes) as notes,
           (select count(*)::int from billing.note_lines) as lines,
           (select count(*)::int from billing.payment_obligations
             where kind = 'credit-note') as obligations,
           (select count(*)::int from billing.outbox_message
             where topic = 'billing.credit-note-issued') as messages,
           (select next_number from billing.document_series
             where id = 'credit-series') as next_number`,
      );
      assert.deepEqual(counts.rows[0], {
        notes: 1,
        lines: 1,
        obligations: 1,
        messages: 1,
        next_number: 2,
      });
    },
    { appOptions: { max: 4 } },
  );
});
