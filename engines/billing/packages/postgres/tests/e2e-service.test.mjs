// Contrato e2e de servicios. El StockPort se reemplaza por un doble que falla ante cualquier
// llamada: una prestacion de servicio no puede tocar existencias. Warranty solo por contrato/fake.
import test from "node:test";
import assert from "node:assert/strict";

import {
  FiscalQueries,
  FulfillmentCommands,
  IntegrationError,
  IntegrationQueries,
  ObligationQueries,
  SaleCommands,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { createForbiddenStock, outboxMessages, outboxTopicsFor } from "./support/e2e.mjs";
import { fulfillmentContext } from "./support/fulfillment.mjs";
import {
  createDraft,
  invoiceDraft,
  issueInvoice,
  registerSeries,
  taxApplication,
} from "./support/invoicing.mjs";
import { CLOCK } from "./support/notes.mjs";
import { dec, line, saleDto } from "./support/sales.mjs";
import { POLICY_QTY } from "./support/warranty.mjs";

const OCCURRED_AT = new Date("2026-04-10T11:00:00.000Z");

test("e2e services: delivery records provision and warranty without touching stock", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await registerSeries(db, a, {
      id: "series-service",
      documentType: "sale-invoice",
      seriesCode: "S",
      numbering: "internal",
    });
    const forbidden = createForbiddenStock();
    const draft = await db.unitOfWork.run(a, () =>
      SaleCommands.create(
        db.saleWriter,
        saleDto({
          id: "sale-svc",
          lines: [
            line("50.00", {
              lineId: "s1",
              kind: "service",
              sellableId: "svc-1",
              quantity: dec("1"),
              taxes: [taxApplication()],
              warrantyPolicy: POLICY_QTY,
            }),
          ],
        }),
      ),
    );
    const confirmed = await db.unitOfWork.run(a, () =>
      FulfillmentCommands.confirmSale(
        {
          sales: db.saleReader,
          saleWriter: db.saleWriter,
          roundingPolicies: db.roundingPolicies,
          stock: forbidden.port,
        },
        { saleId: draft.id, expectedRevision: draft.revision },
      ),
    );
    assert.equal(confirmed.status, "confirmed");
    assert.equal(forbidden.calls.length, 0);

    const delivery = await db.unitOfWork.run(a, () =>
      FulfillmentCommands.registerDelivery(fulfillmentContext(db, forbidden.port), "sale-svc", {
        id: "del-svc",
        occurredAt: OCCURRED_AT,
        lines: [{ saleLineId: "s1", quantity: dec("1") }],
      }),
    );
    assert.equal(delivery.lines[0].kind, "service");
    assert.equal(delivery.lines[0].warehouseId, null);
    assert.equal(forbidden.calls.length, 0);

    await createDraft(
      db,
      a,
      invoiceDraft({
        id: "inv-svc",
        seriesId: "series-service",
        sourceId: "sale-svc",
        sourceLineId: "s1",
        quantity: dec("1"),
        counterparty: { partyId: "party-1", name: "ACME" },
      }),
    );
    const invoice = await issueInvoice(db, a, "inv-svc", {
      idempotencyKey: "issue-svc-key",
      clock: CLOCK,
      paymentPlan: { dueDate: "2026-05-01" },
    });
    assert.equal(invoice.number, 1);
    assert.deepEqual(
      [
        invoice.totals.net.minorUnits,
        invoice.totals.taxes.minorUnits,
        invoice.totals.total.minorUnits,
      ],
      [5000n, 1050n, 6050n],
    );
    const obligations = await db.unitOfWork.run(a, () =>
      ObligationQueries.listByInvoice(db.obligationReader, "inv-svc"),
    );
    assert.deepEqual(
      obligations.map((entry) => [entry.id, entry.direction, entry.amount.minorUnits]),
      [["inv-svc#1", "receivable", 6050n]],
    );
    // Sin mapeo contable el dispatch falla y la factura emitida no cambia.
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          IntegrationQueries.getPostingDispatch(
            db.postingJobReader,
            db.accountingMappingReader,
            "sale-invoice:inv-svc",
          ),
        ),
      (error) =>
        error instanceof IntegrationError && error.name === "AccountingMappingIncompleteError",
    );
    const job = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingJob(db.postingJobReader, "sale-invoice:inv-svc"),
    );
    assert.equal(job.status, "pending");
    assert.equal(job.attempts, 0);
    assert.deepEqual(
      job.lines.map((entry) => [entry.role, entry.side, entry.amount.minorUnits]),
      [
        ["accounts-receivable", "debit", 6050n],
        ["sales-revenue", "credit", 5000n],
        ["output-tax", "credit", 1050n],
      ],
    );
    const fiscal = await db.unitOfWork.run(a, () =>
      FiscalQueries.getFiscalStatus(db.fiscalOperationReader, "inv-svc"),
    );
    assert.equal(fiscal.status, "not-required");

    const messages = await outboxMessages(admin, "company-a");
    assert.deepEqual(outboxTopicsFor(messages, "del-svc"), [
      "billing.delivery-completed",
      "billing.warranty-grant-requested",
    ]);
    const warranty = messages.find((row) => row.topic === "billing.warranty-grant-requested");
    assert.equal(warranty.idempotency_key, "warranty:service-delivery:del-svc:s1");
    assert.equal(warranty.payload.eventKind, "service-delivery");
    assert.equal(warranty.payload.sourceDocumentId, "sale-svc");
    assert.equal(warranty.payload.quantity, "1");
    assert.deepEqual(outboxTopicsFor(messages, "inv-svc"), ["billing.invoice-issued"]);
    assert.deepEqual(outboxTopicsFor(messages, "sale-invoice:inv-svc"), [
      "billing.posting-requested",
    ]);
    assert.equal(
      messages.filter((row) => row.topic === "billing.fiscal-authorization-requested").length,
      0,
    );
  });
});
