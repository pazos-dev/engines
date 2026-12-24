// Contrato e2e de venta diferida. Warranty e Inventory reales quedan verificados solo por contrato y
// doble funcional; el host coordinara esos motores en la misma o distintas transacciones.
import test from "node:test";
import assert from "node:assert/strict";

import {
  FulfillmentCommands,
  FulfillmentError,
  InvoiceError,
  NoteError,
  ObligationQueries,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { outboxMessages, outboxTopicsFor } from "./support/e2e.mjs";
import {
  confirmedStockSale,
  createFakeStock,
  deliveryInput,
  fulfillmentContext,
  runWithStock,
} from "./support/fulfillment.mjs";
import {
  createDraft,
  invoiceDraft,
  issueInvoice,
  registerSeries,
  taxApplication,
} from "./support/invoicing.mjs";
import { CLOCK, issueCreditNote, noteInput, registerNoteSeries } from "./support/notes.mjs";
import { returnContext, returnInput } from "./support/returns.mjs";
import { dec, line, money } from "./support/sales.mjs";
import { POLICY_UNIT } from "./support/warranty.mjs";

const OCCURRED_AT = new Date("2026-04-01T10:00:00.000Z");

test("e2e deferred sale: partial deliveries, partial invoices, credit note and return stay bounded", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("10") });
    await registerSeries(db, a, {
      id: "series-deferred",
      documentType: "sale-invoice",
      seriesCode: "D",
      numbering: "internal",
    });
    await registerNoteSeries(db, a, {
      id: "credit-series",
      documentType: "sale-credit-note",
      seriesCode: "NC",
      numbering: "internal",
    });

    const sale = await confirmedStockSale(db, a, stock, {
      id: "sale-deferred",
      lines: [
        line("10.00", {
          lineId: "l1",
          kind: "product",
          sellableId: "prod-1",
          quantity: dec("3"),
          stockEffect: { articleId: "art-1", warehouseId: "wh-1" },
          taxes: [taxApplication()],
          warrantyPolicy: POLICY_UNIT,
        }),
      ],
    });
    assert.equal(sale.status, "confirmed");
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "10");
    assert.equal(stock.reservationsFor("sale-deferred")[0].status, "confirmed");
    assert.equal(stock.reservationsFor("sale-deferred")[0].remaining.toDecimal(), "3");

    const context = fulfillmentContext(db, stock);
    await runWithStock(db, stock, a, () =>
      FulfillmentCommands.registerDelivery(
        context,
        "sale-deferred",
        deliveryInput({
          id: "del-1",
          occurredAt: OCCURRED_AT,
          lines: [
            {
              saleLineId: "l1",
              quantity: dec("1"),
              warehouseId: "wh-1",
              unitIds: ["u1"],
            },
          ],
        }),
      ),
    );
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "9");
    assert.equal(stock.reservationsFor("sale-deferred")[0].remaining.toDecimal(), "2");

    await createDraft(
      db,
      a,
      invoiceDraft({
        id: "inv-part-1",
        seriesId: "series-deferred",
        sourceId: "sale-deferred",
        sourceLineId: "l1",
        quantity: dec("1"),
        counterparty: { partyId: "party-1", name: "ACME" },
      }),
    );
    const firstInvoice = await issueInvoice(db, a, "inv-part-1", {
      idempotencyKey: "issue-part-1",
      clock: CLOCK,
      paymentPlan: { dueDate: "2026-04-01" },
    });
    assert.equal(firstInvoice.number, 1);
    assert.deepEqual(
      [
        firstInvoice.totals.net.minorUnits,
        firstInvoice.totals.taxes.minorUnits,
        firstInvoice.totals.total.minorUnits,
      ],
      [1000n, 210n, 1210n],
    );
    const firstObligations = await db.unitOfWork.run(a, () =>
      ObligationQueries.listByInvoice(db.obligationReader, "inv-part-1"),
    );
    assert.deepEqual(
      firstObligations.map((entry) => [entry.id, entry.amount.minorUnits]),
      [["inv-part-1#1", 1210n]],
    );

    await runWithStock(db, stock, a, () =>
      FulfillmentCommands.registerDelivery(
        context,
        "sale-deferred",
        deliveryInput({
          id: "del-2",
          occurredAt: OCCURRED_AT,
          lines: [
            {
              saleLineId: "l1",
              quantity: dec("2"),
              warehouseId: "wh-1",
              unitIds: ["u2", "u3"],
            },
          ],
        }),
      ),
    );
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "7");
    assert.equal(stock.reservationsFor("sale-deferred")[0].status, "consumed");

    await createDraft(
      db,
      a,
      invoiceDraft({
        id: "inv-part-2",
        seriesId: "series-deferred",
        sourceId: "sale-deferred",
        sourceLineId: "l1",
        quantity: dec("2"),
        counterparty: { partyId: "party-1", name: "ACME" },
      }),
    );
    const secondInvoice = await issueInvoice(db, a, "inv-part-2", {
      idempotencyKey: "issue-part-2",
      clock: CLOCK,
      paymentPlan: { dueDate: "2026-05-01" },
    });
    assert.equal(secondInvoice.number, 2);
    assert.deepEqual(
      [
        secondInvoice.totals.net.minorUnits,
        secondInvoice.totals.taxes.minorUnits,
        secondInvoice.totals.total.minorUnits,
      ],
      [2000n, 420n, 2420n],
    );
    const secondObligations = await db.unitOfWork.run(a, () =>
      ObligationQueries.listByInvoice(db.obligationReader, "inv-part-2"),
    );
    assert.deepEqual(
      secondObligations.map((entry) => [entry.id, entry.amount.minorUnits]),
      [["inv-part-2#1", 2420n]],
    );
    const usage = await admin.query(
      `select quantity::text as quantity, net_minor::text as net_minor
         from billing.source_line_usage
        where company_id = 'company-a' and source_id = 'sale-deferred'`,
    );
    assert.deepEqual(usage.rows[0], { quantity: "3", net_minor: "3000" });

    await assert.rejects(
      () =>
        createDraft(
          db,
          a,
          invoiceDraft({
            id: "inv-over",
            seriesId: "series-deferred",
            sourceId: "sale-deferred",
            sourceLineId: "l1",
            quantity: dec("1"),
          }),
        ),
      (error) =>
        error instanceof InvoiceError && error.name === "InvoiceSourceQuantityExceededError",
    );
    await assert.rejects(
      () =>
        runWithStock(db, stock, a, () =>
          FulfillmentCommands.registerDelivery(
            context,
            "sale-deferred",
            deliveryInput({
              id: "del-over",
              lines: [
                {
                  saleLineId: "l1",
                  quantity: dec("1"),
                  warehouseId: "wh-1",
                  unitIds: ["u4"],
                },
              ],
            }),
          ),
        ),
      (error) => error instanceof FulfillmentError && error.name === "OverDeliveryError",
    );
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "7");

    const credit = await issueCreditNote(
      db,
      a,
      noteInput({
        id: "cn-1",
        invoiceId: "inv-part-2",
        seriesId: "credit-series",
        amount: money("10.00"),
        dueDate: "2026-04-15",
        reason: "partial price correction",
        idempotencyKey: "cn-key-1",
      }),
    );
    assert.equal(credit.number, 1);
    assert.equal(credit.totals.total.minorUnits, 1000n);
    const corrections = await db.unitOfWork.run(a, () =>
      ObligationQueries.list(db.obligationReader, { limit: 10, noteId: "cn-1" }),
    );
    assert.equal(corrections.items.length, 1);
    assert.deepEqual(
      [
        corrections.items[0].id,
        corrections.items[0].kind,
        corrections.items[0].direction,
        corrections.items[0].dueDate,
        corrections.items[0].amount.minorUnits,
      ],
      ["cn-1#1", "credit-note", "receivable", "2026-04-15", 1000n],
    );
    await assert.rejects(
      () =>
        issueCreditNote(
          db,
          a,
          noteInput({
            id: "cn-over",
            invoiceId: "inv-part-2",
            seriesId: "credit-series",
            amount: money("15.00"),
            idempotencyKey: "cn-over-key",
          }),
        ),
      (error) => error instanceof NoteError && error.name === "NoteOverCreditError",
    );
    const counts = await admin.query(
      `select
         (select count(*)::int from billing.notes where company_id = 'company-a') as notes,
         (select count(*)::int from billing.payment_obligations
           where company_id = 'company-a' and kind = 'credit-note') as corrections,
         (select count(*)::int from billing.payment_obligations
           where company_id = 'company-a' and kind = 'invoice') as invoices,
         (select next_number from billing.document_series
           where company_id = 'company-a' and id = 'credit-series') as next_number`,
    );
    assert.deepEqual(counts.rows[0], { notes: 1, corrections: 1, invoices: 2, next_number: 2 });

    const returnEntry = await db.unitOfWork.run(a, () =>
      FulfillmentCommands.registerReturn(returnContext(db, stock), {
        ...returnInput({
          id: "ret-1",
          direction: "customer",
          saleId: "sale-deferred",
          quantity: dec("1"),
          destination: "quarantine",
          occurredAt: OCCURRED_AT,
        }),
        lines: [
          {
            sourceLineId: "l1",
            quantity: dec("1"),
            warehouseId: "wh-1",
            destination: "quarantine",
            unitIds: ["u1"],
          },
        ],
      }),
    );
    assert.deepEqual(returnEntry.lines[0].unitIds, ["u1"]);
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "8");
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          FulfillmentCommands.registerReturn(returnContext(db, stock), {
            ...returnInput({
              id: "ret-over",
              direction: "customer",
              saleId: "sale-deferred",
              quantity: dec("3"),
            }),
            lines: [
              {
                sourceLineId: "l1",
                quantity: dec("3"),
                warehouseId: "wh-1",
                destination: "quarantine",
                unitIds: ["u1", "u2", "u3"],
              },
            ],
          }),
        ),
      (error) => error instanceof FulfillmentError && error.name === "OverReturnError",
    );
    await assert.rejects(
      () =>
        createDraft(
          db,
          a,
          invoiceDraft({
            id: "inv-after-cn",
            seriesId: "series-deferred",
            sourceId: "sale-deferred",
            sourceLineId: "l1",
            quantity: dec("1"),
          }),
        ),
      (error) =>
        error instanceof InvoiceError && error.name === "InvoiceSourceQuantityExceededError",
    );

    const messages = await outboxMessages(admin, "company-a");
    assert.deepEqual(outboxTopicsFor(messages, "del-1"), [
      "billing.delivery-completed",
      "billing.warranty-grant-requested",
    ]);
    assert.deepEqual(outboxTopicsFor(messages, "ret-1"), [
      "billing.return-completed",
      "billing.warranty-grant-requested",
    ]);
    assert.deepEqual(
      messages
        .filter((row) => row.topic === "billing.warranty-grant-requested")
        .map((row) => row.idempotency_key)
        .toSorted(),
      [
        "warranty:customer-return:ret-1:l1:u1",
        "warranty:product-delivery:del-1:l1:u1",
        "warranty:product-delivery:del-2:l1:u2",
        "warranty:product-delivery:del-2:l1:u3",
      ],
    );
    const warrantyReturn = messages.find(
      (row) => row.idempotency_key === "warranty:customer-return:ret-1:l1:u1",
    );
    assert.equal(warrantyReturn.payload.eventKind, "customer-return");
    assert.equal(warrantyReturn.payload.sourceDocumentId, "sale-deferred");
  });
});
