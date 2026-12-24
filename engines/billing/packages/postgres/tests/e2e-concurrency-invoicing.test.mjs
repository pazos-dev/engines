// Contrato e2e de concurrencia de emision: numeracion de serie, cupo de fuentes e idempotencia
// compiten sobre PostgreSQL real con pool multitenant y efectos durables en la misma UoW.
import test from "node:test";
import assert from "node:assert/strict";

import {
  DocumentSeriesError,
  FiscalQueries,
  IntegrationQueries,
  InvoiceError,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { outboxTopicsFor, outboxMessages, setFiscalRequired } from "./support/e2e.mjs";
import { setMapping } from "./support/integration.mjs";
import {
  confirmedSale,
  createDraft,
  invoiceDraft,
  issueInvoice,
  registerSeries,
} from "./support/invoicing.mjs";
import { dec } from "./support/sales.mjs";

test("e2e concurrency: concurrent issuance on one series keeps sequential numbers and full effects", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      await setMapping(db, a);
      await setFiscalRequired(db, a, "sale-invoice", true);
      await confirmedSale(db, a, "sale-race", { quantity: dec("6") });
      await registerSeries(db, a, {
        id: "series-race",
        documentType: "sale-invoice",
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
            sourceId: "sale-race",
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
      const messages = await outboxMessages(admin, "company-a");
      for (const winner of fulfilled) {
        const id = winner.value.id;
        const obligations = await db.unitOfWork.run(a, () =>
          db.obligationReader.findByInvoiceId(id),
        );
        assert.equal(obligations.length, 1);
        const job = await db.unitOfWork.run(a, () =>
          IntegrationQueries.getPostingJob(db.postingJobReader, `sale-invoice:${id}`),
        );
        assert.equal(job.status, "pending");
        const fiscal = await db.unitOfWork.run(a, () =>
          FiscalQueries.getFiscalStatus(db.fiscalOperationReader, id),
        );
        assert.equal(fiscal.status, "pending");
        assert.deepEqual(outboxTopicsFor(messages, id), [
          "billing.fiscal-authorization-requested",
          "billing.invoice-issued",
        ]);
        assert.deepEqual(outboxTopicsFor(messages, `sale-invoice:${id}`), [
          "billing.posting-requested",
        ]);
      }
      const counts = await admin.query(
        `select
           (select next_number from billing.document_series
             where company_id = 'company-a' and id = 'series-race') as next_number,
           (select count(*)::int from billing.invoices where status = 'issued') as issued,
           (select quantity::text from billing.source_line_usage
             where company_id = 'company-a' and source_id = 'sale-race') as usage,
           (select count(*)::int from billing.payment_obligations) as obligations,
           (select count(*)::int from billing.posting_jobs) as jobs,
           (select count(*)::int from billing.fiscal_operations) as fiscal,
           (select count(*)::int from billing.idempotency_keys
             where operation = 'issue-invoice') as keys,
           (select count(*)::int from billing.outbox_message) as outbox`,
      );
      assert.deepEqual(counts.rows[0], {
        next_number: 5,
        issued: 4,
        usage: "4",
        obligations: 4,
        jobs: 4,
        fiscal: 4,
        keys: 4,
        outbox: 12,
      });
    },
    { appOptions: { max: 8 } },
  );
});

test("e2e concurrency: concurrent source consumption rejects over-invoicing and rolls back loser effects", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      await setMapping(db, a);
      await setFiscalRequired(db, a, "sale-invoice", true);
      await confirmedSale(db, a, "sale-source", { quantity: dec("3") });
      await registerSeries(db, a, {
        id: "series-source",
        documentType: "sale-invoice",
        seriesCode: "C",
        numbering: "internal",
        rangeFrom: 1,
        rangeTo: 5,
      });
      for (const [id, quantity] of [
        ["inv-source-a", dec("2")],
        ["inv-source-b", dec("2")],
      ]) {
        await createDraft(
          db,
          a,
          invoiceDraft({
            id,
            seriesId: "series-source",
            sourceId: "sale-source",
            quantity,
          }),
        );
      }
      const results = await Promise.allSettled([
        issueInvoice(db, a, "inv-source-a", { idempotencyKey: "source-key-a" }),
        issueInvoice(db, a, "inv-source-b", { idempotencyKey: "source-key-b" }),
      ]);
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0].reason instanceof InvoiceError);
      assert.equal(rejected[0].reason.name, "InvoiceSourceQuantityExceededError");
      const winner = fulfilled[0].value;
      assert.equal(winner.number, 1);
      const counts = await admin.query(
        `select
           (select next_number from billing.document_series
             where company_id = 'company-a' and id = 'series-source') as next_number,
           (select count(*)::int from billing.invoices where status = 'issued') as issued,
           (select count(*)::int from billing.invoices where status = 'draft') as draft,
           (select quantity::text from billing.source_line_usage
             where company_id = 'company-a' and source_id = 'sale-source') as usage,
           (select count(*)::int from billing.payment_obligations) as obligations,
           (select count(*)::int from billing.posting_jobs) as jobs,
           (select count(*)::int from billing.fiscal_operations) as fiscal,
           (select count(*)::int from billing.idempotency_keys
             where operation = 'issue-invoice') as keys,
           (select count(*)::int from billing.outbox_message) as outbox`,
      );
      assert.deepEqual(counts.rows[0], {
        next_number: 2,
        issued: 1,
        draft: 1,
        usage: "2",
        obligations: 1,
        jobs: 1,
        fiscal: 1,
        keys: 1,
        outbox: 3,
      });
      const messages = await outboxMessages(admin, "company-a");
      assert.deepEqual(
        messages.map((row) => row.aggregate_id),
        [winner.id, winner.id, `sale-invoice:${winner.id}`].toSorted(),
      );
    },
    { appOptions: { max: 6 } },
  );
});

test("e2e concurrency: concurrent replay of one issuance key produces one effect set", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      await confirmedSale(db, a, "sale-replay", { quantity: dec("2") });
      await registerSeries(db, a, {
        id: "series-replay",
        documentType: "sale-invoice",
        seriesCode: "I",
        numbering: "internal",
        rangeFrom: 1,
        rangeTo: 5,
      });
      await createDraft(
        db,
        a,
        invoiceDraft({
          id: "inv-replay",
          seriesId: "series-replay",
          sourceId: "sale-replay",
          quantity: dec("1"),
        }),
      );
      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          issueInvoice(db, a, "inv-replay", {
            idempotencyKey: "same-issue-key",
            paymentPlan: { dueDate: "2026-04-01" },
          }),
        ),
      );
      assert.deepEqual(
        results.map((entry) => [entry.id, entry.number, entry.status]),
        [
          ["inv-replay", 1, "issued"],
          ["inv-replay", 1, "issued"],
          ["inv-replay", 1, "issued"],
          ["inv-replay", 1, "issued"],
        ],
      );
      const counts = await admin.query(
        `select
           (select next_number from billing.document_series
             where company_id = 'company-a' and id = 'series-replay') as next_number,
           (select quantity::text from billing.source_line_usage
             where company_id = 'company-a' and source_id = 'sale-replay') as usage,
           (select count(*)::int from billing.payment_obligations) as obligations,
           (select count(*)::int from billing.posting_jobs) as jobs,
           (select count(*)::int from billing.fiscal_operations) as fiscal,
           (select count(*)::int from billing.idempotency_keys
             where operation = 'issue-invoice') as keys,
           (select count(*)::int from billing.outbox_message
             where topic = 'billing.invoice-issued') as issued_messages,
           (select count(*)::int from billing.outbox_message
             where topic = 'billing.posting-requested') as posting_messages`,
      );
      assert.deepEqual(counts.rows[0], {
        next_number: 2,
        usage: "1",
        obligations: 1,
        jobs: 1,
        fiscal: 1,
        keys: 1,
        issued_messages: 1,
        posting_messages: 1,
      });
    },
    { appOptions: { max: 6 } },
  );
});
