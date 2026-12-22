import test from "node:test";
import assert from "node:assert/strict";

import { InvoiceCommands, OutboxError } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  confirmedSale,
  createDraft,
  invoiceDraft,
  issuanceContext,
  issueInvoice,
  registerSeries,
} from "./support/invoicing.mjs";
import { dec } from "./support/sales.mjs";

const CLOCK = { now: () => new Date("2026-03-15T23:30:00.000Z") };

test("issuance postgres: mid-transaction failure rolls back number, usage, obligations, outbox and key", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await confirmedSale(db, a, "sale-1", { quantity: dec("2") });
    await registerSeries(db, a, {
      id: "series-rollback",
      seriesCode: "R",
      rangeFrom: 1,
      rangeTo: 3,
    });
    await createDraft(
      db,
      a,
      invoiceDraft({
        id: "inv-rollback",
        seriesId: "series-rollback",
        quantity: dec("1"),
      }),
    );
    await db.unitOfWork.run(a, () =>
      db.outbox.enqueue({
        id: "invoice-issued:inv-rollback",
        topic: "billing.invoice-issued",
        aggregateId: "inv-rollback",
        idempotencyKey: "blocker",
        payload: { payloadVersion: 1, blocker: true },
      }),
    );
    await assert.rejects(
      () =>
        issueInvoice(db, a, "inv-rollback", {
          idempotencyKey: "k-rollback",
          clock: CLOCK,
        }),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
    );

    const counter = await admin.query(
      "select next_number from billing.document_series where id = 'series-rollback'",
    );
    assert.equal(counter.rows[0].next_number, 1);
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.source_line_usage")).rows[0]
        .count,
      0,
    );
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.payment_obligations")).rows[0]
        .count,
      0,
    );
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.posting_jobs")).rows[0].count,
      0,
    );
    assert.equal(
      (
        await admin.query(
          "select count(*)::int as count from billing.idempotency_keys where operation = 'issue-invoice'",
        )
      ).rows[0].count,
      0,
    );
    const invoice = await admin.query(
      `select status, number, issued_at, accounting_date from billing.invoices where id = 'inv-rollback'`,
    );
    assert.deepEqual(invoice.rows[0], {
      status: "draft",
      number: null,
      issued_at: null,
      accounting_date: null,
    });

    await admin.query(
      "delete from billing.outbox_message where id = 'invoice-issued:inv-rollback'",
    );
    const retried = await issueInvoice(db, a, "inv-rollback", {
      idempotencyKey: "k-rollback",
      clock: CLOCK,
    });
    assert.equal(retried.status, "issued");
    assert.equal(retried.number, 1);
    const obligations = await admin.query(
      "select count(*)::int as count from billing.payment_obligations where invoice_id = 'inv-rollback'",
    );
    assert.equal(obligations.rows[0].count, 1);
  });
});

test("issuance postgres: explicit rollback after issue leaves nothing and the same key can retry", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await confirmedSale(db, a, "sale-1", { quantity: dec("1") });
    await registerSeries(db, a, {
      id: "series-manual",
      seriesCode: "M",
      rangeFrom: 1,
      rangeTo: 1,
    });
    await createDraft(
      db,
      a,
      invoiceDraft({ id: "inv-manual", seriesId: "series-manual", quantity: dec("1") }),
    );
    const context = issuanceContext(db, { clock: CLOCK });
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, async () => {
          await InvoiceCommands.issueInvoice(context, "inv-manual", {
            idempotencyKey: "k-manual",
            paymentPlan: { dueDate: "2026-04-01" },
          });
          throw new Error("rollback after issuance");
        }),
      /rollback after issuance/,
    );
    for (const [table, expected] of [
      ["payment_obligations", 0],
      ["outbox_message", 0],
      ["posting_jobs", 0],
      ["source_line_usage", 0],
      ["idempotency_keys", 0],
    ]) {
      const count = await admin.query(`select count(*)::int as count from billing.${table}`);
      assert.equal(count.rows[0].count, expected, `${table} rolled back`);
    }
    const counter = await admin.query(
      "select next_number from billing.document_series where id = 'series-manual'",
    );
    assert.equal(counter.rows[0].next_number, 1);
    const retried = await issueInvoice(db, a, "inv-manual", {
      idempotencyKey: "k-manual",
      clock: CLOCK,
    });
    assert.equal(retried.status, "issued");
    assert.equal(retried.number, 1);
  });
});
