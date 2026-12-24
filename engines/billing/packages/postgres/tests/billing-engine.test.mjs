import assert from "node:assert/strict";
import test from "node:test";

import { Billing, CompanyScopeError } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { createFakeFiscalPort } from "./support/e2e.mjs";
import { createFakeStock } from "./support/fulfillment.mjs";
import { invoiceDraft } from "./support/invoicing.mjs";
import { UYU, dec, line, saleDto } from "./support/sales.mjs";
import { purchaseDto, purchaseLine } from "./support/purchases.mjs";

const CLOCK = { now: () => new Date("2026-03-15T12:00:00.000Z") };

test("billing engine: one instantiated facade runs commands and queries with its bound scope", async () => {
  await withDatabase(async ({ app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const b = scope("company-b");
    const stock = createFakeStock();
    const fiscal = createFakeFiscalPort({}).port;
    const billing = new Billing(db, { scope: a, clock: CLOCK, stock, fiscal });
    assert.equal(billing instanceof Billing, true);
    assert.equal(db.billing({ scope: a, clock: CLOCK, stock, fiscal }) instanceof Billing, true);

    await billing.registerSeries({
      id: "series-1",
      documentType: "sale-invoice",
      seriesCode: "A",
      numbering: "internal",
      rangeFrom: 1,
      rangeTo: 10,
    });
    const quote = await billing.createQuote({
      id: "quote-1",
      direction: "sale",
      counterparty: { partyId: "party-1", name: "ACME" },
      currency: UYU,
      pricesIncludeTaxes: false,
      lines: [line("10.00")],
    });
    assert.equal(quote.status, "draft");
    assert.equal((await billing.getQuote("quote-1")).id, "quote-1");

    const sale = await billing.createSale(
      saleDto({ id: "sale-1", lines: [line("10.00", { quantity: dec("1") })] }),
    );
    const confirmed = await billing.confirmSale({
      saleId: "sale-1",
      expectedRevision: sale.revision,
    });
    assert.equal(confirmed.status, "confirmed");
    const draft = await billing.createInvoiceDraft(
      invoiceDraft({ id: "inv-1", seriesId: "series-1", sourceId: "sale-1" }),
    );
    assert.equal(draft.status, "draft");
    const issued = await billing.issueInvoice("inv-1", {
      idempotencyKey: "issue-1",
      paymentPlan: { dueDate: "2026-04-01" },
    });
    assert.equal(issued.status, "issued");
    assert.equal(issued.number, 1);
    assert.equal((await billing.getInvoice("inv-1")).id, "inv-1");
    assert.equal((await billing.listObligationsByInvoice("inv-1")).length, 1);
    assert.equal((await billing.listSeries()).length, 1);
    const jobs = await billing.listPostingJobs({ limit: 10 });
    assert.equal(jobs.items.length, 1);
    assert.equal(jobs.items[0].factId, "sale-invoice:inv-1");
    assert.equal((await billing.getFiscalStatus("inv-1")).status, "not-required");

    const purchase = await billing.createPurchase(
      purchaseDto({ id: "purchase-1", lines: [purchaseLine("10.00")] }),
    );
    assert.equal(purchase.status, "draft");
    assert.equal((await billing.getPurchase("purchase-1")).id, "purchase-1");

    await billing.setAccountingMapping({
      ledgerId: "ledger-1",
      journalId: "journal-1",
      accounts: {
        "accounts-receivable": "acc-ar",
        "sales-revenue": "acc-sales",
        "output-tax": "acc-output-tax",
        "accounts-payable": "acc-ap",
        "purchase-cost": "acc-purchase",
        "input-tax": "acc-input-tax",
      },
    });
    const dispatch = await billing.getPostingDispatch("sale-invoice:inv-1");
    assert.equal(dispatch.entryId, "sale-invoice:inv-1");
    const posted = await billing.recordPostingSuccess("sale-invoice:inv-1", dispatch.entryId);
    assert.equal(posted.status, "posted");

    const other = db.billing({ scope: b, clock: CLOCK, stock, fiscal });
    assert.equal(await other.getInvoice("inv-1"), null);
    assert.equal((await other.listSeries()).length, 0);

    assert.throws(
      () =>
        new Billing(db, {
          scope: { companyId: " " },
          clock: CLOCK,
          stock,
          fiscal,
        }),
      (error) => error instanceof CompanyScopeError,
    );
  });
});
