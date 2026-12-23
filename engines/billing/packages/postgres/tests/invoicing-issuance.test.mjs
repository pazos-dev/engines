import test from "node:test";
import assert from "node:assert/strict";

import { InvoiceError, InvoiceQueries, ObligationQueries } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  confirmedPurchase,
  confirmedSale,
  createDraft,
  invoiceDraft,
  issueInvoice,
  registerSeries,
} from "./support/invoicing.mjs";
import { dec } from "./support/sales.mjs";

const CLOCK = { now: () => new Date("2026-03-15T23:30:00.000Z") };

test("issuance postgres: issue is atomic with obligations, outbox, usage and idempotency", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await confirmedSale(db, a, "sale-1", { quantity: dec("3") });
    const draft = await createDraft(db, a, invoiceDraft({ id: "inv-issue", quantity: dec("1") }));
    const issued = await issueInvoice(db, a, "inv-issue", {
      idempotencyKey: "issue-key",
      clock: CLOCK,
      paymentPlan: {
        installments: [
          { dueDate: "2026-04-01" },
          { dueDate: "2026-05-01" },
          { dueDate: "2026-06-01" },
        ],
      },
    });
    assert.equal(issued.status, "issued");
    assert.equal(issued.number, null);
    assert.equal(issued.issuedAt.toISOString(), "2026-03-15T23:30:00.000Z");
    assert.equal(issued.accountingDate, "2026-03-15");
    assert.equal(issued.totals.total.toDecimal(), draft.totals.total.toDecimal());

    const obligations = await db.unitOfWork.run(a, () =>
      ObligationQueries.listByInvoice(db.obligationReader, "inv-issue"),
    );
    assert.deepEqual(
      obligations.map((entry) => [entry.id, entry.direction, entry.amount.toDecimal()]),
      [
        ["inv-issue#1", "receivable", "3.63"],
        ["inv-issue#2", "receivable", "3.63"],
        ["inv-issue#3", "receivable", "3.63"],
      ],
    );
    const obligationRows = await admin.query(
      `select id, invoice_id, sequence, amount_minor::text as amount_minor,
              due_date::text as due_date, direction, kind
         from billing.payment_obligations order by sequence asc`,
    );
    assert.deepEqual(obligationRows.rows, [
      {
        id: "inv-issue#1",
        invoice_id: "inv-issue",
        sequence: 1,
        amount_minor: "363",
        due_date: "2026-04-01",
        direction: "receivable",
        kind: "invoice",
      },
      {
        id: "inv-issue#2",
        invoice_id: "inv-issue",
        sequence: 2,
        amount_minor: "363",
        due_date: "2026-05-01",
        direction: "receivable",
        kind: "invoice",
      },
      {
        id: "inv-issue#3",
        invoice_id: "inv-issue",
        sequence: 3,
        amount_minor: "363",
        due_date: "2026-06-01",
        direction: "receivable",
        kind: "invoice",
      },
    ]);

    const outbox = await admin.query(
      `select producer, id, topic, aggregate_id, idempotency_key, status, payload
         from billing.outbox_message order by id asc`,
    );
    assert.equal(outbox.rows.length, 2);
    const invoiceRow = outbox.rows.find((row) => row.topic === "billing.invoice-issued");
    assert.ok(invoiceRow);
    assert.equal(invoiceRow.producer, "billing");
    assert.equal(invoiceRow.id, "invoice-issued:inv-issue");
    assert.equal(invoiceRow.topic, "billing.invoice-issued");
    assert.equal(invoiceRow.aggregate_id, "inv-issue");
    assert.equal(invoiceRow.idempotency_key, "invoice:inv-issue:issued");
    assert.equal(invoiceRow.status, "pending");
    assert.equal(invoiceRow.payload.payloadVersion, 1);
    assert.equal(invoiceRow.payload.invoiceId, "inv-issue");
    assert.equal(invoiceRow.payload.obligations.length, 3);
    const postingRow = outbox.rows.find((row) => row.topic === "billing.posting-requested");
    assert.ok(postingRow);
    assert.equal(postingRow.aggregate_id, "sale-invoice:inv-issue");
    assert.equal(postingRow.idempotency_key, "posting:sale-invoice:inv-issue:attempt:1");
    assert.equal(postingRow.payload.payloadVersion, 1);

    const usage = await admin.query(
      `select quantity::text as quantity, net_minor::text as net_minor
         from billing.source_line_usage where source_id = 'sale-1' and source_line_id = 'l1'`,
    );
    assert.deepEqual(usage.rows, [{ quantity: "1", net_minor: "900" }]);
    const keys = await admin.query(
      "select operation, status, result_ref from billing.idempotency_keys",
    );
    assert.deepEqual(keys.rows, [
      { operation: "issue-invoice", status: "completed", result_ref: "inv-issue" },
    ]);

    const replayed = await issueInvoice(db, a, "inv-issue", {
      idempotencyKey: "issue-key",
      clock: CLOCK,
      paymentPlan: {
        installments: [
          { dueDate: "2026-04-01" },
          { dueDate: "2026-05-01" },
          { dueDate: "2026-06-01" },
        ],
      },
    });
    assert.equal(replayed.id, issued.id);
    assert.equal(replayed.status, "issued");
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.payment_obligations")).rows[0]
        .count,
      3,
    );
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.outbox_message")).rows[0]
        .count,
      2,
    );
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.source_line_usage")).rows[0]
        .count,
      1,
    );

    await assert.rejects(
      () =>
        issueInvoice(db, a, "inv-issue", {
          idempotencyKey: "issue-key",
          clock: CLOCK,
          paymentPlan: { dueDate: "2026-05-01" },
        }),
      (error) => error.name === "IdempotencyKeyConflictError",
    );
    await assert.rejects(
      () =>
        issueInvoice(db, a, "inv-issue", {
          idempotencyKey: "other-key",
          clock: CLOCK,
          paymentPlan: { dueDate: "2026-04-01" },
        }),
      (error) => error instanceof InvoiceError && error.name === "InvoiceAlreadyIssuedError",
    );
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.payment_obligations")).rows[0]
        .count,
      3,
    );

    const fetched = await db.unitOfWork.run(a, () =>
      InvoiceQueries.get(db.invoiceReader, "inv-issue"),
    );
    assert.equal(fetched.status, "issued");
    assert.equal(fetched.issuedAt.toISOString(), "2026-03-15T23:30:00.000Z");
    assert.equal(fetched.accountingDate, "2026-03-15");
    const listed = await db.unitOfWork.run(a, () =>
      InvoiceQueries.list(db.invoiceReader, { limit: 10, status: "issued" }),
    );
    assert.deepEqual(
      listed.items.map((entry) => entry.id),
      ["inv-issue"],
    );
  });
});

test("issuance postgres: series numbering, external series, purchase voucher and accountingDate", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await confirmedSale(db, a, "sale-1", { quantity: dec("4") });
    await confirmedPurchase(db, a, "purchase-1", { quantity: dec("2") });
    await registerSeries(db, a, {
      id: "sale-internal",
      seriesCode: "A",
      numbering: "internal",
      rangeFrom: 1,
      rangeTo: 5,
    });
    await registerSeries(db, a, {
      id: "sale-external",
      seriesCode: "E",
      numbering: "external",
    });
    await registerSeries(db, a, {
      id: "purchase-internal",
      documentType: "purchase-invoice",
      seriesCode: "P",
      numbering: "internal",
    });
    await createDraft(
      db,
      a,
      invoiceDraft({ id: "inv-a", seriesId: "sale-internal", quantity: dec("1") }),
    );
    await createDraft(
      db,
      a,
      invoiceDraft({ id: "inv-b", seriesId: "sale-internal", quantity: dec("1") }),
    );
    await createDraft(
      db,
      a,
      invoiceDraft({ id: "inv-ext", seriesId: "sale-external", quantity: dec("1") }),
    );
    const voucher = { typeCode: "CFE", series: "A", number: "000123" };
    await createDraft(
      db,
      a,
      invoiceDraft({
        id: "pinv-1",
        direction: "purchase",
        seriesId: "purchase-internal",
        supplierVoucher: voucher,
        quantity: dec("1"),
      }),
    );

    const first = await issueInvoice(db, a, "inv-a", { idempotencyKey: "k-a" });
    const second = await issueInvoice(db, a, "inv-b", { idempotencyKey: "k-b" });
    assert.equal(first.number, 1);
    assert.equal(first.seriesId, "sale-internal");
    assert.equal(second.number, 2);
    const external = await issueInvoice(db, a, "inv-ext", {
      idempotencyKey: "k-ext",
      accountingDate: "2026-03-31",
    });
    assert.equal(external.number, null);
    assert.equal(external.accountingDate, "2026-03-31");
    const purchase = await issueInvoice(db, a, "pinv-1", { idempotencyKey: "k-p" });
    assert.equal(purchase.number, 1);
    assert.deepEqual(purchase.supplierVoucher, voucher);
    assert.equal(purchase.direction, "purchase");
    const obligations = await db.unitOfWork.run(a, () =>
      ObligationQueries.listByInvoice(db.obligationReader, "pinv-1"),
    );
    assert.equal(obligations.length, 1);
    assert.equal(obligations[0].direction, "payable");
    assert.equal(obligations[0].partyId, "supplier-1");
    const topics = await admin.query(
      `select aggregate_id, topic from billing.outbox_message
       order by aggregate_id asc, topic asc`,
    );
    assert.deepEqual(topics.rows, [
      { aggregate_id: "inv-a", topic: "billing.invoice-issued" },
      { aggregate_id: "inv-b", topic: "billing.invoice-issued" },
      { aggregate_id: "inv-ext", topic: "billing.invoice-issued" },
      { aggregate_id: "pinv-1", topic: "billing.purchase-invoice-registered" },
      { aggregate_id: "purchase-invoice:pinv-1", topic: "billing.posting-requested" },
      { aggregate_id: "sale-invoice:inv-a", topic: "billing.posting-requested" },
      { aggregate_id: "sale-invoice:inv-b", topic: "billing.posting-requested" },
      { aggregate_id: "sale-invoice:inv-ext", topic: "billing.posting-requested" },
    ]);
    const duplicateNumber = await admin.query(
      `select count(*)::int as count from billing.invoices
        where series_id = 'sale-internal' and number is not null`,
    );
    assert.equal(duplicateNumber.rows[0].count, 2);

    const replayed = await issueInvoice(db, a, "inv-a", { idempotencyKey: "k-a" });
    assert.equal(replayed.id, "inv-a");
    assert.equal(replayed.number, 1);
    const seriesCounter = await admin.query(
      "select next_number from billing.document_series where id = 'sale-internal'",
    );
    assert.equal(seriesCounter.rows[0].next_number, 3);
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.payment_obligations")).rows[0]
        .count,
      4,
    );
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.outbox_message")).rows[0]
        .count,
      8,
    );
  });
});
