import test from "node:test";
import assert from "node:assert/strict";

import { DocumentSeriesError, InvoiceError } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  confirmedSale,
  createDraft,
  invoiceDraft,
  issueInvoice,
  registerSeries,
} from "./support/invoicing.mjs";
import { dec } from "./support/sales.mjs";

test("issuance postgres: concurrent internal numbering has no duplicates or gaps and rejects exhaustion", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      await confirmedSale(db, a, "sale-1", { quantity: dec("10") });
      await registerSeries(db, a, {
        id: "series-race",
        seriesCode: "R",
        numbering: "internal",
        rangeFrom: 1,
        rangeTo: 4,
      });
      for (let index = 1; index <= 6; index += 1) {
        await createDraft(
          db,
          a,
          invoiceDraft({
            id: `inv-race-${String(index)}`,
            seriesId: "series-race",
            quantity: dec("1"),
          }),
        );
      }
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, (_, index) =>
          issueInvoice(db, a, `inv-race-${String(index + 1)}`, {
            idempotencyKey: `race-key-${String(index + 1)}`,
          }),
        ),
      );
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 4);
      assert.equal(rejected.length, 2);
      assert.deepEqual(
        fulfilled.map((entry) => entry.value.number).toSorted((left, right) => left - right),
        [1, 2, 3, 4],
      );
      for (const failure of rejected) {
        assert.ok(failure.reason instanceof DocumentSeriesError);
        assert.equal(failure.reason.name, "DocumentSeriesExhaustedError");
      }
      const counter = await admin.query(
        "select next_number from billing.document_series where id = 'series-race'",
      );
      assert.equal(counter.rows[0].next_number, 5);
      const issuedRows = await admin.query(
        `select number from billing.invoices
          where status = 'issued' order by number asc`,
      );
      assert.deepEqual(
        issuedRows.rows.map((row) => row.number),
        [1, 2, 3, 4],
      );
      const obligations = await admin.query(
        "select count(*)::int as count from billing.payment_obligations",
      );
      assert.equal(obligations.rows[0].count, 4);
      const outbox = await admin.query("select count(*)::int as count from billing.outbox_message");
      assert.equal(outbox.rows[0].count, 8);
      const usage = await admin.query(
        `select quantity::text as quantity from billing.source_line_usage
          where source_id = 'sale-1' and source_line_id = 'l1'`,
      );
      assert.equal(usage.rows[0].quantity, "4");
    },
    { appOptions: { max: 8 } },
  );
});

test("issuance postgres: concurrent issuance of one invoice succeeds once and rolls back the loser number", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      await confirmedSale(db, a, "sale-1", { quantity: dec("2") });
      await registerSeries(db, a, {
        id: "series-same",
        seriesCode: "S",
        numbering: "internal",
        rangeFrom: 1,
        rangeTo: 5,
      });
      await createDraft(
        db,
        a,
        invoiceDraft({ id: "inv-same", seriesId: "series-same", quantity: dec("1") }),
      );
      const results = await Promise.allSettled([
        issueInvoice(db, a, "inv-same", { idempotencyKey: "same-key-a" }),
        issueInvoice(db, a, "inv-same", { idempotencyKey: "same-key-b" }),
      ]);
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0].reason instanceof InvoiceError);
      assert.equal(rejected[0].reason.name, "InvoiceAlreadyIssuedError");
      assert.equal(fulfilled[0].value.number, 1);
      const counter = await admin.query(
        "select next_number from billing.document_series where id = 'series-same'",
      );
      assert.equal(counter.rows[0].next_number, 2);
      assert.equal(
        (await admin.query("select count(*)::int as count from billing.payment_obligations"))
          .rows[0].count,
        1,
      );
      assert.equal(
        (await admin.query("select count(*)::int as count from billing.outbox_message")).rows[0]
          .count,
        2,
      );
      const keys = await admin.query("select count(*)::int as count from billing.idempotency_keys");
      assert.equal(keys.rows[0].count, 1);
      const usage = await admin.query(
        `select quantity::text as quantity from billing.source_line_usage
          where source_id = 'sale-1' and source_line_id = 'l1'`,
      );
      assert.equal(usage.rows[0].quantity, "1");
    },
    { appOptions: { max: 6 } },
  );
});

test("issuance postgres: concurrent issue rejects over-invoicing a source line atomically", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      await confirmedSale(db, a, "sale-1", { quantity: dec("3") });
      await registerSeries(db, a, {
        id: "series-source",
        seriesCode: "C",
        numbering: "internal",
        rangeFrom: 1,
        rangeTo: 5,
      });
      await createDraft(
        db,
        a,
        invoiceDraft({
          id: "inv-source-a",
          seriesId: "series-source",
          quantity: dec("2"),
        }),
      );
      await createDraft(
        db,
        a,
        invoiceDraft({
          id: "inv-source-b",
          seriesId: "series-source",
          quantity: dec("2"),
        }),
      );
      const results = await Promise.allSettled([
        issueInvoice(db, a, "inv-source-a", {
          idempotencyKey: "source-key-a",
          paymentPlan: {
            installments: [{ dueDate: "2026-04-01" }, { dueDate: "2026-05-01" }],
          },
        }),
        issueInvoice(db, a, "inv-source-b", {
          idempotencyKey: "source-key-b",
          paymentPlan: {
            installments: [{ dueDate: "2026-04-01" }, { dueDate: "2026-05-01" }],
          },
        }),
      ]);
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0].reason instanceof InvoiceError);
      assert.equal(rejected[0].reason.name, "InvoiceSourceQuantityExceededError");
      const winner = fulfilled[0].value;
      assert.equal(winner.number, 1);
      assert.equal(winner.status, "issued");
      const counter = await admin.query(
        "select next_number from billing.document_series where id = 'series-source'",
      );
      assert.equal(counter.rows[0].next_number, 2);
      const usage = await admin.query(
        `select quantity::text as quantity from billing.source_line_usage
          where source_id = 'sale-1' and source_line_id = 'l1'`,
      );
      assert.equal(usage.rows[0].quantity, "2");
      const obligations = await admin.query(
        `select invoice_id, count(*)::int as count from billing.payment_obligations
          group by invoice_id`,
      );
      assert.deepEqual(obligations.rows, [{ invoice_id: winner.id, count: 2 }]);
      const outbox = await admin.query(
        "select aggregate_id, topic from billing.outbox_message order by aggregate_id, topic",
      );
      assert.deepEqual(
        outbox.rows.map((row) => [row.aggregate_id, row.topic]),
        [
          [winner.id, "billing.invoice-issued"],
          [`sale-invoice:${winner.id}`, "billing.posting-requested"],
        ],
      );
      const keys = await admin.query("select key from billing.idempotency_keys order by key");
      assert.equal(keys.rows.length, 1);
    },
    { appOptions: { max: 6 } },
  );
});
