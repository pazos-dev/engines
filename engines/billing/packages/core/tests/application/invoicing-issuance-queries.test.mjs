import test from "node:test";
import assert from "node:assert/strict";

import {
  IdempotencyError,
  InvoiceCommands,
  InvoiceError,
  InvoiceQueries,
  ObligationError,
  ObligationQueries,
} from "../../dist/index.js";
import { amount } from "../support/fixtures.mjs";
import { createFakeInvoicing } from "../support/invoice-fakes.mjs";
import { createFakePurchases } from "../support/purchase-fakes.mjs";
import { createFakeSales, createFakeIdempotency } from "../support/sales-fakes.mjs";
import {
  assertDomainError,
  confirmedSale,
  createDraft,
  draftDto,
  issueDraft,
} from "../support/invoicing-app.mjs";

const CLOCK = { now: () => new Date("2026-03-15T23:30:00.000Z") };

async function setupSale() {
  const sales = createFakeSales();
  const purchases = createFakePurchases();
  const invoicing = createFakeInvoicing();
  const idempotency = createFakeIdempotency();
  await confirmedSale(sales, "sale-1");
  const draft = await createDraft(invoicing, sales, purchases, draftDto());
  return { sales, purchases, invoicing, idempotency, draft };
}

test("issue invoice: idempotent replay returns stored result, conflicts fail and issued stays immutable", async () => {
  const { sales, purchases, invoicing, idempotency } = await setupSale();
  const options = {
    idempotencyKey: "issue-replay",
    paymentPlan: { dueDate: "2026-04-01" },
  };
  const issued = await issueDraft(
    invoicing,
    sales,
    purchases,
    idempotency,
    CLOCK,
    "inv-1",
    options,
  );
  const statsAfterFirst = { ...invoicing.stats };
  const replayed = await issueDraft(
    invoicing,
    sales,
    purchases,
    idempotency,
    CLOCK,
    "inv-1",
    options,
  );
  assert.equal(replayed.id, issued.id);
  assert.equal(replayed.number, issued.number);
  assert.equal(replayed.issuedAt.toISOString(), issued.issuedAt.toISOString());
  assert.deepEqual(invoicing.stats, statsAfterFirst);
  assert.equal(invoicing.obligations.size, 1);
  assert.equal(invoicing.outboxMessages.length, 2);

  await assert.rejects(
    () =>
      issueDraft(invoicing, sales, purchases, idempotency, CLOCK, "inv-1", {
        idempotencyKey: "issue-replay",
        paymentPlan: { dueDate: "2026-05-01" },
      }),
    (error) => {
      assert.ok(error instanceof IdempotencyError);
      assert.equal(error.code, "IDEMPOTENCY_KEY_CONFLICT");
      return true;
    },
  );
  await assert.rejects(
    () =>
      issueDraft(invoicing, sales, purchases, idempotency, CLOCK, "inv-1", {
        idempotencyKey: "issue-new-key",
        paymentPlan: { dueDate: "2026-04-01" },
      }),
    (error) => assertDomainError(error, "InvoiceAlreadyIssuedError", InvoiceError),
  );
  assert.equal(invoicing.obligations.size, 1);
  assert.equal(invoicing.outboxMessages.length, 2);

  const updated = await InvoiceQueries.get(invoicing.invoiceReader, "inv-1");
  assert.equal(updated.status, "issued");
  assert.equal(updated.number, null);
  assert.equal(updated.issuedAt.toISOString(), "2026-03-15T23:30:00.000Z");
  assert.equal(updated.accountingDate, "2026-03-15");
  await assert.rejects(
    () =>
      InvoiceCommands.updateDraft(
        invoicing.invoiceReader,
        invoicing.invoiceWriter,
        sales.saleReader,
        purchases.purchaseReader,
        invoicing.documentSeriesReader,
        invoicing.usageStore,
        {
          invoiceId: "inv-1",
          expectedRevision: 1,
          ...draftDto({ id: "inv-1" }),
        },
      ),
    (error) => assertDomainError(error, "InvoiceAlreadyIssuedError", InvoiceError),
  );
});

test("issue invoice: validates key, invoice, dates, plan and exposes issued queries and obligations", async () => {
  const { sales, purchases, invoicing, idempotency } = await setupSale();
  await assert.rejects(
    () =>
      issueDraft(invoicing, sales, purchases, idempotency, CLOCK, "missing", {
        idempotencyKey: "k-missing",
        paymentPlan: { dueDate: "2026-04-01" },
      }),
    (error) => assertDomainError(error, "InvoiceNotFoundError", InvoiceError),
  );
  await assert.rejects(
    () =>
      issueDraft(invoicing, sales, purchases, idempotency, CLOCK, "inv-1", {
        idempotencyKey: "k-empty",
        accountingDate: "2026-02-30",
        paymentPlan: { dueDate: "2026-04-01" },
      }),
    (error) => assertDomainError(error, "InvalidInvoiceAccountingDateError", InvoiceError),
  );
  await assert.rejects(
    () =>
      issueDraft(invoicing, sales, purchases, idempotency, CLOCK, "inv-1", {
        idempotencyKey: "",
        paymentPlan: { dueDate: "2026-04-01" },
      }),
    (error) => assertDomainError(error, "InvalidInvoiceIdempotencyKeyError", InvoiceError),
  );
  await assert.rejects(
    () =>
      issueDraft(invoicing, sales, purchases, idempotency, CLOCK, "inv-1", {
        idempotencyKey: "k-plan",
        paymentPlan: {
          installments: [{ dueDate: "2026-04-01", amount: amount("1.00") }],
        },
      }),
    (error) => assertDomainError(error, "InvalidPaymentPlanError", ObligationError),
  );

  const issued = await issueDraft(invoicing, sales, purchases, idempotency, CLOCK, "inv-1", {
    idempotencyKey: "k-query",
    paymentPlan: {
      installments: [
        { dueDate: "2026-04-01", amount: amount("5.00") },
        { dueDate: "2026-05-01", amount: amount("5.89") },
      ],
    },
  });
  assert.equal(issued.status, "issued");
  const listed = await InvoiceQueries.list(invoicing.invoiceReader, {
    limit: 10,
    status: "issued",
  });
  assert.deepEqual(
    listed.items.map((entry) => entry.id),
    ["inv-1"],
  );
  const obligationsPage = await ObligationQueries.list(invoicing.obligationReader, {
    limit: 1,
    invoiceId: "inv-1",
    direction: "receivable",
  });
  assert.equal(obligationsPage.items.length, 1);
  assert.equal(obligationsPage.nextCursor, "inv-1#1");
  const next = await ObligationQueries.list(invoicing.obligationReader, {
    limit: 5,
    after: obligationsPage.nextCursor,
    invoiceId: "inv-1",
  });
  assert.deepEqual(
    next.items.map((entry) => entry.id),
    ["inv-1#2"],
  );
});
