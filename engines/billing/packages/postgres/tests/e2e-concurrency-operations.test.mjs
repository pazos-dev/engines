// Contrato e2e de concurrencia entre modulos: reintentos de posteo, autorizacion fiscal externa y
// entregas parciales con garantia comparten el control de locks y constraints de PostgreSQL real.
import test from "node:test";
import assert from "node:assert/strict";

import {
  FiscalCommands,
  FulfillmentCommands,
  FulfillmentError,
  IntegrationCommands,
  IntegrationQueries,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { outboxMessages, setFiscalRequired } from "./support/e2e.mjs";
import {
  confirmedStockSale,
  createFakeStock,
  deliveryInput,
  fulfillmentContext,
} from "./support/fulfillment.mjs";
import { setMapping } from "./support/integration.mjs";
import { registerSeries } from "./support/invoicing.mjs";
import { issuedSaleInvoice } from "./support/notes.mjs";
import { dec, line } from "./support/sales.mjs";
import { POLICY_QTY } from "./support/warranty.mjs";

const AUTH_AT = new Date("2026-03-16T10:00:00.000Z");

test("e2e concurrency: concurrent posting retry adds one attempt and keeps accounting identity", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const firstDb = databaseFor(app);
      const secondDb = databaseFor(app);
      const a = scope("company-a");
      await setMapping(firstDb, a);
      await issuedSaleInvoice(firstDb, a, {
        invoiceId: "inv-retry",
        saleId: "sale-retry",
        issueKey: "issue-retry",
      });
      await firstDb.unitOfWork.run(a, () =>
        IntegrationCommands.recordPostingFailure(
          firstDb.postingJobReader,
          firstDb.postingJobWriter,
          "sale-invoice:inv-retry",
          "timeout",
        ),
      );
      const results = await Promise.allSettled([
        firstDb.unitOfWork.run(a, () =>
          IntegrationCommands.retryPosting(
            firstDb.postingJobReader,
            firstDb.postingJobWriter,
            firstDb.outbox,
            "sale-invoice:inv-retry",
          ),
        ),
        secondDb.unitOfWork.run(a, () =>
          IntegrationCommands.retryPosting(
            secondDb.postingJobReader,
            secondDb.postingJobWriter,
            secondDb.outbox,
            "sale-invoice:inv-retry",
          ),
        ),
      ]);
      const fulfilledRetries = results.filter((entry) => entry.status === "fulfilled");
      const rejectedRetries = results.filter((entry) => entry.status === "rejected");
      assert.ok(fulfilledRetries.length >= 1, "one concurrent retry transitions the failed job");
      for (const failure of rejectedRetries) {
        assert.equal(failure.reason.name, "InvalidPostingTransitionError");
      }
      const job = await firstDb.unitOfWork.run(a, () =>
        IntegrationQueries.getPostingJob(firstDb.postingJobReader, "sale-invoice:inv-retry"),
      );
      assert.equal(job.status, "pending");
      assert.equal(job.attempts, 1);
      const dispatch = await firstDb.unitOfWork.run(a, () =>
        IntegrationQueries.getPostingDispatch(
          firstDb.postingJobReader,
          firstDb.accountingMappingReader,
          "sale-invoice:inv-retry",
        ),
      );
      assert.equal(dispatch.entryId, "sale-invoice:inv-retry");
      assert.equal(dispatch.idempotencyKey, "posting:sale-invoice:inv-retry");
      const messages = await admin.query(
        `select idempotency_key from billing.outbox_message
          where company_id = 'company-a' and topic = 'billing.posting-requested'
            and aggregate_id = 'sale-invoice:inv-retry' order by idempotency_key asc`,
      );
      assert.deepEqual(
        messages.rows.map((row) => row.idempotency_key),
        [
          "posting:sale-invoice:inv-retry:attempt:1",
          "posting:sale-invoice:inv-retry:attempt:2",
        ],
      );
      const counts = await admin.query(
        `select
           (select count(*)::int from billing.posting_jobs where company_id = 'company-a') as jobs,
           (select count(*)::int from billing.payment_obligations where company_id = 'company-a') as obligations`,
      );
      assert.deepEqual(counts.rows[0], { jobs: 1, obligations: 1 });
    },
    { appOptions: { max: 8 } },
  );
});

test("e2e concurrency: competing fiscal authorizations for one number have a single winner", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const firstDb = databaseFor(app);
      const secondDb = databaseFor(app);
      const a = scope("company-a");
      await setFiscalRequired(firstDb, a, "sale-invoice", true);
      await registerSeries(firstDb, a, {
        id: "series-ext",
        documentType: "sale-invoice",
        seriesCode: "E",
        numbering: "external",
      });
      await issuedSaleInvoice(firstDb, a, {
        invoiceId: "inv-ext-a",
        saleId: "sale-ext-a",
        seriesId: "series-ext",
        issueKey: "issue-ext-a",
      });
      await issuedSaleInvoice(firstDb, a, {
        invoiceId: "inv-ext-b",
        saleId: "sale-ext-b",
        seriesId: "series-ext",
        issueKey: "issue-ext-b",
      });
      for (const documentId of ["inv-ext-a", "inv-ext-b"]) {
        await firstDb.unitOfWork.run(a, () =>
          FiscalCommands.markFiscalRequesting(
            firstDb.fiscalOperationReader,
            firstDb.fiscalOperationWriter,
            documentId,
          ),
        );
      }
      const results = await Promise.allSettled([
        firstDb.unitOfWork.run(a, () =>
          FiscalCommands.recordFiscalAuthorization(
            firstDb.fiscalOperationReader,
            firstDb.fiscalOperationWriter,
            firstDb.fiscalDocumentNumbers,
            "inv-ext-a",
            { authorizationCode: "F-1", authorizedAt: AUTH_AT, number: 400 },
          ),
        ),
        secondDb.unitOfWork.run(a, () =>
          FiscalCommands.recordFiscalAuthorization(
            secondDb.fiscalOperationReader,
            secondDb.fiscalOperationWriter,
            secondDb.fiscalDocumentNumbers,
            "inv-ext-b",
            { authorizationCode: "F-1", authorizedAt: AUTH_AT, number: 400 },
          ),
        ),
      ]);
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].reason.name, "FiscalDuplicateNumberError");
      const winner = fulfilled[0].value.documentId;
      const loser = winner === "inv-ext-a" ? "inv-ext-b" : "inv-ext-a";
      const invoices = await admin.query(
        `select id, number from billing.invoices where company_id = 'company-a' order by id asc`,
      );
      assert.equal(invoices.rows.find((row) => row.id === winner).number, 400);
      assert.equal(invoices.rows.find((row) => row.id === loser).number, null);
      const operations = await admin.query(
        `select operation_id, status from billing.fiscal_operations
          where company_id = 'company-a' order by operation_id asc`,
      );
      assert.equal(operations.rows.length, 2);
      assert.equal(operations.rows.find((row) => row.operation_id === winner).status, "authorized");
      assert.equal(operations.rows.find((row) => row.operation_id === loser).status, "requesting");
      const messages = await outboxMessages(
        admin,
        "company-a",
        "billing.fiscal-authorization-requested",
      );
      assert.equal(messages.length, 2);
    },
    { appOptions: { max: 8 } },
  );
});

test("e2e concurrency: concurrent partial deliveries cannot over-deliver or duplicate warranty", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const firstDb = databaseFor(app);
      const secondDb = databaseFor(app);
      const a = scope("company-a");
      const saleStock = createFakeStock();
      await confirmedStockSale(firstDb, a, saleStock, {
        id: "sale-del-race",
        stockPolicy: "backorder",
        lines: [
          line("10.00", {
            lineId: "l1",
            kind: "product",
            sellableId: "prod-1",
            quantity: dec("3"),
            stockEffect: { articleId: "art-1", warehouseId: "wh-1" },
            warrantyPolicy: POLICY_QTY,
          }),
        ],
      });
      const leftStock = createFakeStock();
      const rightStock = createFakeStock();
      for (const stock of [leftStock, rightStock]) {
        stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("10") });
      }
      const results = await Promise.allSettled([
        firstDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerDelivery(
            fulfillmentContext(firstDb, leftStock),
            "sale-del-race",
            deliveryInput({ id: "del-race-a", quantity: dec("2") }),
          ),
        ),
        secondDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerDelivery(
            fulfillmentContext(secondDb, rightStock),
            "sale-del-race",
            deliveryInput({ id: "del-race-b", quantity: dec("2") }),
          ),
        ),
      ]);
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0].reason instanceof FulfillmentError);
      assert.equal(rejected[0].reason.name, "OverDeliveryError");
      const counts = await admin.query(
        `select
           (select count(*)::int from billing.deliveries where company_id = 'company-a') as deliveries,
           (select count(*)::int from billing.delivery_lines where company_id = 'company-a') as lines,
           (select delivered_quantity::text from billing.sale_line_delivery_totals
             where company_id = 'company-a') as delivered,
           (select count(*)::int from billing.outbox_message
             where company_id = 'company-a' and topic = 'billing.delivery-completed') as completed,
           (select count(*)::int from billing.outbox_message
             where company_id = 'company-a' and topic = 'billing.warranty-grant-requested') as warranty`,
      );
      assert.deepEqual(counts.rows[0], {
        deliveries: 1,
        lines: 1,
        delivered: "2",
        completed: 1,
        warranty: 1,
      });
    },
    { appOptions: { max: 4 } },
  );
});
