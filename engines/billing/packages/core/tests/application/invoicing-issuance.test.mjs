import test from "node:test";
import assert from "node:assert/strict";

import { DocumentSeriesCommands, ObligationQueries } from "../../dist/index.js";
import { createFakeInvoicing } from "../support/invoice-fakes.mjs";
import { createFakePurchases } from "../support/purchase-fakes.mjs";
import { createFakeSales, createFakeIdempotency } from "../support/sales-fakes.mjs";
import {
  confirmedPurchase,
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

test("issue invoice: sale issuance freezes dates, creates exact obligations and enqueues outbox", async () => {
  const { sales, purchases, invoicing, idempotency, draft } = await setupSale();
  const issued = await issueDraft(invoicing, sales, purchases, idempotency, CLOCK, draft.id, {
    idempotencyKey: "issue-1",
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
  assert.equal(issued.seriesId, null);
  assert.equal(issued.issuedAt.toISOString(), "2026-03-15T23:30:00.000Z");
  assert.equal(issued.accountingDate, "2026-03-15");
  assert.equal(issued.totals.total.toDecimal(), draft.totals.total.toDecimal());
  assert.equal(issued.totals.total.toDecimal(), "10.89");

  const obligations = await ObligationQueries.listByInvoice(invoicing.obligationReader, draft.id);
  assert.deepEqual(
    obligations.map((entry) => [entry.id, entry.direction, entry.sequence, entry.dueDate]),
    [
      ["inv-1#1", "receivable", 1, "2026-04-01"],
      ["inv-1#2", "receivable", 2, "2026-05-01"],
      ["inv-1#3", "receivable", 3, "2026-06-01"],
    ],
  );
  assert.equal(
    obligations.reduce((sum, entry) => sum + entry.amount.minorUnits, 0n),
    issued.totals.total.minorUnits,
  );
  assert.equal(obligations[0].partyId, "party-1");
  assert.equal(obligations[0].kind, "invoice");

  assert.equal(invoicing.outboxMessages.length, 1);
  const message = invoicing.outboxMessages[0];
  assert.equal(message.topic, "billing.invoice-issued");
  assert.equal(message.aggregateId, "inv-1");
  assert.equal(message.producer, "billing");
  assert.match(message.idempotencyKey, /inv-1/);
  assert.equal(message.payload.payloadVersion, 1);
  assert.equal(message.payload.invoiceId, "inv-1");
  assert.equal(message.payload.status, "issued");
  assert.equal(message.payload.obligations.length, 3);
  assert.equal(message.payload.totals.total.minorUnits, "1089");

  const usage = invoicing.usages.get("sale\u0000sale-1\u0000l1");
  assert.equal(usage.quantity.toDecimal(), "1");
  assert.equal(usage.net.toDecimal(), "9.00");
  assert.equal(usage.total.toDecimal(), "10.89");
});

test("issue invoice: internal series assigns numbers, external leaves null and purchase keeps voucher", async () => {
  const sales = createFakeSales();
  const purchases = createFakePurchases();
  const invoicing = createFakeInvoicing();
  const idempotency = createFakeIdempotency();
  await confirmedSale(sales, "sale-1");
  await confirmedSale(sales, "sale-2");
  await confirmedPurchase(purchases, "purchase-1");
  await DocumentSeriesCommands.register(invoicing.documentSeriesWriter, {
    id: "sale-internal",
    documentType: "sale-invoice",
    seriesCode: "A",
    numbering: "internal",
    rangeFrom: 10,
    rangeTo: 20,
  });
  await DocumentSeriesCommands.register(invoicing.documentSeriesWriter, {
    id: "sale-external",
    documentType: "sale-invoice",
    seriesCode: "E",
    numbering: "external",
  });
  await DocumentSeriesCommands.register(invoicing.documentSeriesWriter, {
    id: "purchase-internal",
    documentType: "purchase-invoice",
    seriesCode: "P",
    numbering: "internal",
  });
  await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({ id: "inv-10", seriesId: "sale-internal" }),
  );
  await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({ id: "inv-11", seriesId: "sale-internal", sourceId: "sale-2" }),
  );
  await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({ id: "inv-ext", seriesId: "sale-external" }),
  );
  const voucher = { typeCode: "CFE", series: "A", number: "000123" };
  const purchaseDraft = await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({
      id: "pinv-1",
      direction: "purchase",
      sourceType: "purchase",
      sourceId: "purchase-1",
      counterparty: { partyId: "supplier-1", name: "Supplier" },
      issuerSnapshot: { taxId: "RUT-1", name: "Issuer SA" },
      seriesId: "purchase-internal",
      supplierVoucher: voucher,
    }),
  );

  const first = await issueDraft(invoicing, sales, purchases, idempotency, CLOCK, "inv-10", {
    idempotencyKey: "k-10",
    paymentPlan: { dueDate: "2026-04-01" },
  });
  assert.equal(first.number, 10);
  const second = await issueDraft(invoicing, sales, purchases, idempotency, CLOCK, "inv-11", {
    idempotencyKey: "k-11",
    paymentPlan: { dueDate: "2026-04-01" },
  });
  assert.equal(second.number, 11);
  const external = await issueDraft(invoicing, sales, purchases, idempotency, CLOCK, "inv-ext", {
    idempotencyKey: "k-ext",
    accountingDate: "2026-03-31",
    paymentPlan: { dueDate: "2026-04-15" },
  });
  assert.equal(external.number, null);
  assert.equal(external.accountingDate, "2026-03-31");

  const purchase = await issueDraft(
    invoicing,
    sales,
    purchases,
    idempotency,
    CLOCK,
    purchaseDraft.id,
    {
      idempotencyKey: "k-purchase",
      paymentPlan: { dueDate: "2026-04-10" },
    },
  );
  assert.equal(purchase.number, 1);
  assert.equal(purchase.supplierVoucher.typeCode, "CFE");
  assert.equal(purchase.supplierVoucher.number, "000123");
  const purchaseObligations = await ObligationQueries.listByInvoice(
    invoicing.obligationReader,
    "pinv-1",
  );
  assert.equal(purchaseObligations.length, 1);
  assert.equal(purchaseObligations[0].direction, "payable");
  assert.equal(purchaseObligations[0].partyId, "supplier-1");
  assert.equal(
    invoicing.outboxMessages.find((message) => message.aggregateId === "pinv-1").topic,
    "billing.purchase-invoice-registered",
  );
});
