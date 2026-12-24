import test from "node:test";
import assert from "node:assert/strict";

import {
  CommercialCalculation,
  IntegrationCommands,
  IntegrationQueries,
  PostingJobBuilder,
  RoundingPolicy,
  postingFactId,
  ValidityWindow,
} from "../../dist/index.js";
import { USD, UYU, amount, exchangeRate, serviceLine } from "../support/fixtures.mjs";
import { createFakePosting } from "../support/integration-fakes.mjs";
import { allocatedLine, invoiceOf } from "../support/invoice-fixtures.mjs";
import {
  FULL_ACCOUNTS,
  amountsByRoleSide,
  assertBalanced,
  issueAllSix,
} from "../support/integration-app.mjs";

test("posting jobs: one balanced job per economic fact with frozen role lines", async () => {
  const { env, purchaseInvoice, saleCredit, saleDebit, purchaseCredit, purchaseDebit } =
    await issueAllSix();
  assert.equal(env.invoicing.posting.jobs.size, 6);

  const saleJob = env.invoicing.posting.jobs.get(postingFactId("sale-invoice", "inv-1"));
  assert.equal(saleJob.documentKind, "sale-invoice");
  assert.equal(saleJob.documentId, "inv-1");
  assert.equal(saleJob.factId, postingFactId("sale-invoice", "inv-1"));
  assert.equal(saleJob.accountingDate, "2026-03-15");
  assert.equal(saleJob.currency.code, "UYU");
  assert.deepEqual(amountsByRoleSide(saleJob), {
    "debit:accounts-receivable": 1089n,
    "credit:sales-revenue": 900n,
    "credit:output-tax": 189n,
  });
  assertBalanced(saleJob);
  assert.ok(saleJob.lines.find((line) => line.role === "output-tax").description.includes("IVA21"));

  const purchaseJob = env.invoicing.posting.jobs.get(postingFactId("purchase-invoice", "pinv-1"));
  assert.equal(purchaseJob.documentKind, "purchase-invoice");
  assert.equal(purchaseInvoice.totals.total.minorUnits, 1230n);
  assert.deepEqual(amountsByRoleSide(purchaseJob), {
    "debit:purchase-cost": 1020n,
    "debit:input-tax": 210n,
    "credit:accounts-payable": 1230n,
  });
  assertBalanced(purchaseJob);

  const jobs = [
    ["cn-s-1", "sale-credit-note"],
    ["dn-s-1", "sale-debit-note"],
    ["cn-p-1", "purchase-credit-note"],
    ["dn-p-1", "purchase-debit-note"],
  ];
  for (const [documentId, kind] of jobs) {
    const factId = postingFactId(kind, documentId);
    const job = env.invoicing.posting.jobs.get(factId);
    assert.equal(job.documentKind, kind);
    assert.equal(job.documentId, documentId);
    assert.equal(job.factId, factId);
    assertBalanced(job);
  }
  assert.deepEqual(
    amountsByRoleSide(env.invoicing.posting.jobs.get(postingFactId("sale-credit-note", "cn-s-1"))),
    {
      "debit:sales-revenue": saleCredit.totals.net.minorUnits,
      "debit:output-tax": saleCredit.totals.taxes.minorUnits,
      "credit:accounts-receivable": 500n,
    },
  );
  assert.deepEqual(
    amountsByRoleSide(env.invoicing.posting.jobs.get(postingFactId("sale-debit-note", "dn-s-1"))),
    {
      "debit:accounts-receivable": 200n,
      "credit:sales-revenue": saleDebit.totals.net.minorUnits,
      "credit:output-tax": saleDebit.totals.taxes.minorUnits,
    },
  );
  const recoverable = (note) =>
    note.lines[0].taxes
      .filter((tax) => tax.purchaseTreatment === "credit")
      .reduce((sum, tax) => sum + tax.amount.minorUnits, 0n);
  assert.deepEqual(
    amountsByRoleSide(
      env.invoicing.posting.jobs.get(postingFactId("purchase-credit-note", "cn-p-1")),
    ),
    {
      "debit:accounts-payable": 1230n,
      "credit:purchase-cost": purchaseCredit.totals.total.minorUnits - recoverable(purchaseCredit),
      "credit:input-tax": recoverable(purchaseCredit),
    },
  );
  assert.deepEqual(
    amountsByRoleSide(
      env.invoicing.posting.jobs.get(postingFactId("purchase-debit-note", "dn-p-1")),
    ),
    {
      "debit:purchase-cost": purchaseDebit.totals.total.minorUnits - recoverable(purchaseDebit),
      "debit:input-tax": recoverable(purchaseDebit),
      "credit:accounts-payable": 2000n,
    },
  );

  const rebuilt = PostingJobBuilder.fromInvoice(env.invoicing.invoices.get("inv-1"));
  assert.deepEqual(
    rebuilt.lines.map((line) => [line.role, line.side, line.amount.minorUnits]),
    saleJob.lines.map((line) => [line.role, line.side, line.amount.minorUnits]),
  );
  const rebuiltNote = PostingJobBuilder.fromNote(env.notes.notes.get("cn-s-1"));
  assert.equal(rebuiltNote.documentKind, "sale-credit-note");
  assert.equal(rebuiltNote.factId, postingFactId("sale-credit-note", "cn-s-1"));
});

test("posting dispatch: frozen exchange rate travels as rates for the host worker", async () => {
  const rate = exchangeRate(USD, UYU, "40.5");
  const validity = new ValidityWindow({
    validFrom: new Date("2026-01-01T00:00:00.000Z"),
    validUntil: new Date("2026-02-01T00:00:00.000Z"),
  });
  const sourceLine = serviceLine(amount("0.00"), {
    unitPrice: {
      kind: "reference",
      source: "list",
      referenceId: "list-1",
      amount: amount("10.00", USD),
      override: null,
      conversion: { exchangeRate: rate, source: "central-bank", validity },
    },
  });
  const calculation = CommercialCalculation.calculate({
    currency: UYU,
    pricesIncludeTaxes: false,
    roundingPolicy: RoundingPolicy.default(),
    lines: [sourceLine],
  });
  const calcLine = calculation.lines[0];
  const source = {
    sourceType: "sale",
    sourceId: "sale-usd",
    sourceLineId: "l1",
    currency: UYU,
    kind: calcLine.kind,
    sellableId: "svc-1",
    description: null,
    price: calcLine.price,
    lineDiscount: null,
    taxes: [],
    stockEffect: null,
    calculation: calcLine,
  };
  const issued = invoiceOf({ lines: [allocatedLine("il-1", [{ source }])] }).issue({
    number: null,
    issuedAt: new Date("2026-03-15T12:00:00.000Z"),
    accountingDate: "2026-03-15",
  });
  const job = PostingJobBuilder.fromInvoice(issued);
  assert.equal(job.rates.length, 1);
  assert.equal(job.rates[0].equals(rate), true);
  assert.equal(job.rates[0].factor.toDecimal(), "40.5");

  const posting = createFakePosting();
  await posting.postingJobWriter.insert(job);
  await IntegrationCommands.setAccountingMapping(posting.accountingMappingWriter, {
    ledgerId: "ledger-1",
    journalId: "journal-1",
    accounts: FULL_ACCOUNTS,
  });
  const dispatch = await IntegrationQueries.getPostingDispatch(
    posting.postingJobReader,
    posting.accountingMappingReader,
    job.factId,
  );
  assert.equal(dispatch.rates.length, 1);
  assert.equal(dispatch.rates[0].equals(rate), true);
  assert.equal(dispatch.lines[0].amount.minorUnits, 40500n);
});
