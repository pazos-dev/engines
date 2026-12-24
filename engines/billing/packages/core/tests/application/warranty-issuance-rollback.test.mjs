import test from "node:test";
import assert from "node:assert/strict";

import {
  DocumentSeriesCommands,
  FulfillmentCommands,
  NoteCommands,
  OutboxError,
  SaleCommands,
} from "../../dist/index.js";
import { amount, UYU } from "../support/fixtures.mjs";
import { createFulfillmentEnvironment } from "../support/fulfillment-fakes.mjs";
import { dec, saleDto } from "../support/fulfillment-fixtures.mjs";
import { createFakeInvoicing } from "../support/invoice-fakes.mjs";
import { createFakeSales, createFakeIdempotency } from "../support/sales-fakes.mjs";
import { createFakePurchases } from "../support/purchase-fakes.mjs";
import { createDraft, draftDto, issueDraft } from "../support/invoicing-app.mjs";
import { line } from "../support/sales-app-fixtures.mjs";
import { createNoteEnvironment, issuedSaleInvoice, noteInput } from "../support/notes-fixtures.mjs";

const POLICY_QTY = { policyId: "pol-qty", tracking: "quantity", term: { days: 30 } };

function warrantyMessages(env) {
  return env.outbox.messages.filter(
    (message) => message.topic === "billing.warranty-grant-requested",
  );
}

function withPolicy(lineInput, warrantyPolicy) {
  return { ...lineInput, warrantyPolicy };
}

test("notes: credit note issuance never emits warranty events", async () => {
  const env = createNoteEnvironment();
  await issuedSaleInvoice(env, {
    invoiceId: "inv-note",
    saleId: "sale-note",
    saleLines: [
      line("10.00", "l1", {
        quantity: dec("1"),
        warrantyPolicy: POLICY_QTY,
      }),
    ],
  });
  await DocumentSeriesCommands.register(env.invoicing.documentSeriesWriter, {
    id: "credit-series",
    documentType: "sale-credit-note",
    seriesCode: "NC",
    numbering: "internal",
  });
  await env.transaction(() =>
    NoteCommands.issueCreditNote(
      env.context,
      noteInput({
        id: "cn-1",
        seriesId: "credit-series",
        invoiceId: "inv-note",
        amount: amount("2.00"),
        dueDate: "2026-04-10",
        idempotencyKey: "cn-key-1",
      }),
    ),
  );
  assert.equal(
    env.invoicing.outboxMessages.filter(
      (message) => message.topic === "billing.warranty-grant-requested",
    ).length,
    0,
  );
});

test("invoicing: partial and consolidated invoice issuance never emits warranty events", async () => {
  const sales = createFakeSales();
  const purchases = createFakePurchases();
  const invoicing = createFakeInvoicing();
  const idempotency = createFakeIdempotency();
  const policyLine = (quantity) => withPolicy(line("10.00", "l1", { quantity }), POLICY_QTY);
  for (const id of ["sale-1", "sale-2"]) {
    const created = await SaleCommands.create(
      sales.saleWriter,
      saleDto({
        id,
        currency: UYU,
        lines: [policyLine(dec("2"))],
      }),
    );
    await SaleCommands.confirm(sales.saleReader, sales.saleWriter, sales.roundingPolicies, {
      saleId: id,
      expectedRevision: created.revision,
    });
  }
  const partial = await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({ id: "inv-partial", sourceId: "sale-1", quantity: dec("1") }),
  );
  await issueDraft(
    invoicing,
    sales,
    purchases,
    idempotency,
    {
      now: () => new Date("2026-03-15T12:00:00.000Z"),
    },
    partial.id,
    { idempotencyKey: "issue-partial", paymentPlan: { dueDate: "2026-04-01" } },
  );
  const consolidated = await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({
      id: "inv-cons",
      lines: [
        {
          lineId: "il-1",
          sources: [
            { sourceType: "sale", sourceId: "sale-1", sourceLineId: "l1", quantity: dec("1") },
            { sourceType: "sale", sourceId: "sale-2", sourceLineId: "l1", quantity: dec("1") },
          ],
        },
      ],
    }),
  );
  await issueDraft(
    invoicing,
    sales,
    purchases,
    idempotency,
    { now: () => new Date("2026-03-15T12:00:00.000Z") },
    consolidated.id,
    { idempotencyKey: "issue-cons", paymentPlan: { dueDate: "2026-04-01" } },
  );
  const warranty = invoicing.outboxMessages.filter(
    (message) => message.topic === "billing.warranty-grant-requested",
  );
  assert.equal(warranty.length, 0);
  assert.ok(invoicing.outboxMessages.some((message) => message.topic === "billing.invoice-issued"));
});

test("rollback: outbox failure leaves no service fact or warranty event", async () => {
  const env = createFulfillmentEnvironment();
  const sale = await SaleCommands.create(
    env.sales.saleWriter,
    saleDto({
      id: "sale-rb",
      lines: [
        withPolicy(
          {
            lineId: "s1",
            kind: "service",
            sellableId: "svc-1",
            quantity: dec("1"),
            unitPrice: {
              kind: "reference",
              source: "list",
              referencePrice: amount("10.00"),
            },
          },
          POLICY_QTY,
        ),
      ],
    }),
  );
  await env.transaction(() =>
    FulfillmentCommands.confirmSale(env.context, {
      saleId: sale.id,
      expectedRevision: sale.revision,
    }),
  );
  await env.outbox.outbox.enqueue({
    id: "warranty-grant-requested:service-delivery:del-rb:s1",
    topic: "billing.warranty-grant-requested",
    aggregateId: "del-rb",
    idempotencyKey: "warranty:service-delivery:del-rb:s1",
    payload: { payloadVersion: 1 },
  });
  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.registerDelivery(env.context, sale.id, {
          id: "del-rb",
          lines: [{ saleLineId: "s1", quantity: dec("1") }],
        }),
      ),
    (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
  );
  assert.equal(await env.fulfillment.deliveryReader.findById("del-rb"), null);
  assert.equal(await env.fulfillment.deliveryReader.findById("del-rb"), null);
  assert.equal(warrantyMessages(env).length, 1);
  assert.equal(env.outbox.messages.length, 1);
  assert.equal(env.stock.movements().length, 0);
});
