import assert from "node:assert/strict";
import test from "node:test";

import {
  IdempotencyError,
  InvoiceQueries,
  NoteCommands,
  NoteError,
  NoteQueries,
  ObligationQueries,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  issueCreditNote,
  issuedPurchaseInvoice,
  issuedSaleInvoice,
  noteContext,
  noteInput,
  registerNoteSeries,
} from "./support/notes.mjs";
import { money } from "./support/sales.mjs";
import { createFakeStock } from "./support/returns.mjs";

test("notes postgres: credit/debit issues atomically with obligations, outbox, cost and idempotency", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const invoice = await issuedSaleInvoice(db, a, { invoiceId: "inv-1", saleId: "sale-1" });
    await registerNoteSeries(db, a, {
      id: "credit-series",
      documentType: "sale-credit-note",
      seriesCode: "NC",
      numbering: "internal",
    });
    const usageBefore = await admin.query(
      `select quantity::text as quantity, net_minor::text as net_minor
         from billing.source_line_usage
        where company_id = 'company-a' and source_id = 'sale-1' and source_line_id = 'l1'`,
    );
    const stock = createFakeStock();
    const first = await issueCreditNote(
      db,
      a,
      noteInput({
        id: "cn-1",
        invoiceId: "inv-1",
        seriesId: "credit-series",
        amount: money("5.00"),
        dueDate: "2026-04-10",
        idempotencyKey: "cn-key-1",
      }),
    );
    assert.equal(first.number, 1);
    assert.equal(first.totals.total.minorUnits, 500n);
    assert.equal(first.lines[0].sourceLineTotal.minorUnits, invoice.totals.total.minorUnits);

    const rows = await admin.query(
      `select
         (select count(*)::int from billing.notes where company_id = 'company-a') as notes,
         (select count(*)::int from billing.note_lines where company_id = 'company-a') as lines,
         (select credited_minor::text from billing.invoice_line_credit_totals
           where company_id = 'company-a' and invoice_id = 'inv-1' and invoice_line_id = 'il-1') as credited,
         (select count(*)::int from billing.payment_obligations
           where company_id = 'company-a' and kind = 'credit-note') as obligations,
         (select count(*)::int from billing.outbox_message
           where company_id = 'company-a' and topic = 'billing.credit-note-issued') as messages,
         (select count(*)::int from billing.outbox_message
           where company_id = 'company-a' and topic = 'billing.cost-recorded') as costs`,
    );
    assert.deepEqual(rows.rows[0], {
      notes: 1,
      lines: 1,
      credited: "500",
      obligations: 1,
      messages: 1,
      costs: 0,
    });
    const obligation = await admin.query(
      `select id, invoice_id, note_id, kind, direction, amount_minor::text as amount_minor,
              due_date::text as due_date
         from billing.payment_obligations where kind = 'credit-note'`,
    );
    assert.deepEqual(obligation.rows, [
      {
        id: "cn-1#1",
        invoice_id: null,
        note_id: "cn-1",
        kind: "credit-note",
        direction: "receivable",
        amount_minor: "500",
        due_date: "2026-04-10",
      },
    ]);
    const usageAfter = await admin.query(
      `select quantity::text as quantity, net_minor::text as net_minor
         from billing.source_line_usage
        where company_id = 'company-a' and source_id = 'sale-1' and source_line_id = 'l1'`,
    );
    assert.deepEqual(usageAfter.rows, usageBefore.rows);
    const fetched = await db.unitOfWork.run(a, () => InvoiceQueries.get(db.invoiceReader, "inv-1"));
    assert.equal(fetched.totals.total.minorUnits, invoice.totals.total.minorUnits);
    assert.equal(stock.movements().length, 0);

    const replay = await issueCreditNote(
      db,
      a,
      noteInput({
        id: "cn-1",
        invoiceId: "inv-1",
        seriesId: "credit-series",
        amount: money("5.00"),
        dueDate: "2026-04-10",
        idempotencyKey: "cn-key-1",
      }),
    );
    assert.equal(replay.id, "cn-1");
    const counter = await admin.query(
      `select next_number from billing.document_series where id = 'credit-series'`,
    );
    assert.equal(counter.rows[0].next_number, 2);
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.notes")).rows[0].count,
      1,
    );
    assert.equal(
      (
        await admin.query(
          "select count(*)::int as count from billing.outbox_message where topic = 'billing.credit-note-issued'",
        )
      ).rows[0].count,
      1,
    );
    await assert.rejects(
      () =>
        issueCreditNote(
          db,
          a,
          noteInput({
            id: "cn-1",
            invoiceId: "inv-1",
            seriesId: "credit-series",
            amount: money("1.00"),
            dueDate: "2026-04-10",
            idempotencyKey: "cn-key-1",
          }),
        ),
      (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
    );
    await assert.rejects(
      () =>
        issueCreditNote(
          db,
          a,
          noteInput({
            id: "cn-1",
            invoiceId: "inv-1",
            seriesId: "credit-series",
            amount: money("5.00"),
            dueDate: "2026-04-10",
            idempotencyKey: "other-key",
          }),
        ),
      (error) => error instanceof NoteError && error.name === "NoteAlreadyExistsError",
    );
    await assert.rejects(
      () =>
        issueCreditNote(
          db,
          a,
          noteInput({
            id: "cn-over",
            invoiceId: "inv-1",
            seriesId: "credit-series",
            amount: money("5.90"),
            dueDate: "2026-04-10",
            idempotencyKey: "cn-over-key",
          }),
        ),
      (error) => error instanceof NoteError && error.name === "NoteOverCreditError",
    );
    assert.equal(
      (
        await admin.query(
          `select next_number from billing.document_series where id = 'credit-series'`,
        )
      ).rows[0].next_number,
      2,
    );
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.notes")).rows[0].count,
      1,
    );
    assert.equal(
      (
        await admin.query(
          "select count(*)::int as count from billing.payment_obligations where kind = 'credit-note'",
        )
      ).rows[0].count,
      1,
    );

    const listA = await db.unitOfWork.run(a, () =>
      NoteQueries.list(db.noteReader, {
        limit: 10,
        kind: "credit",
        direction: "sale",
        sourceInvoiceId: "inv-1",
      }),
    );
    assert.deepEqual(
      listA.items.map((entry) => entry.id),
      ["cn-1"],
    );
    const getA = await db.unitOfWork.run(a, () => NoteQueries.get(db.noteReader, "cn-1"));
    assert.equal(getA.id, "cn-1");
    assert.equal(await db.unitOfWork.run(a, () => NoteQueries.get(db.noteReader, "missing")), null);

    const purchaseInvoice = await issuedPurchaseInvoice(db, a, {
      invoiceId: "pinv-1",
      purchaseId: "purchase-1",
    });
    assert.equal(purchaseInvoice.direction, "purchase");
    const debit = await db.unitOfWork.run(a, () =>
      NoteCommands.issueDebitNote(
        noteContext(db),
        noteInput({
          id: "dn-1",
          invoiceId: "pinv-1",
          amount: money("20.00"),
          reason: "freight surcharge",
          actorId: "buyer-1",
          dueDate: "2026-04-20",
          idempotencyKey: "dn-key-1",
        }),
      ),
    );
    assert.equal(debit.supplierVoucher.typeCode, "CFE");
    const debitMessages = await admin.query(
      `select topic, payload from billing.outbox_message
        where company_id = 'company-a' and topic like 'billing.%-note-issued'
        order by topic asc, aggregate_id asc`,
    );
    assert.ok(debitMessages.rows.some((row) => row.payload.kind === "debit"));
    const creditNote = await issueCreditNote(
      db,
      a,
      noteInput({
        id: "cn-p-1",
        invoiceId: "pinv-1",
        amount: money("12.30"),
        reason: "price correction",
        actorId: "buyer-1",
        idempotencyKey: "cn-p-key-1",
      }),
    );
    assert.equal(creditNote.direction, "purchase");
    const costRows = await admin.query(
      `select payload from billing.outbox_message
        where company_id = 'company-a' and topic = 'billing.cost-recorded'
          and id in ('cost-recorded:dn-1', 'cost-recorded:cn-p-1')
        order by id asc`,
    );
    assert.equal(costRows.rows.length, 2);
    const creditCost = costRows.rows.find((row) => row.payload.noteId === "cn-p-1");
    assert.equal(creditCost.payload.kind, "purchase-credit-note");
    assert.equal(creditCost.payload.delta.minorUnits, "-1020");
    const debitCost = costRows.rows.find((row) => row.payload.noteId === "dn-1");
    assert.equal(debitCost.payload.kind, "purchase-debit-note");
    assert.ok(BigInt(debitCost.payload.delta.minorUnits) > 0n);
    const obligations = await db.unitOfWork.run(a, () =>
      ObligationQueries.list(db.obligationReader, { limit: 20, kind: "debit-note" }),
    );
    assert.equal(obligations.items.length, 1);
    assert.equal(obligations.items[0].noteId, "dn-1");
  });
});
