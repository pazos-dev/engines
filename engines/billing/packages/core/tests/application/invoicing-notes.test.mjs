import test from "node:test";
import assert from "node:assert/strict";

import {
  DocumentSeriesCommands,
  IdempotencyError,
  NoteCommands,
  NoteError,
  NoteQueries,
  ObligationQueries,
} from "../../dist/index.js";
import { amount, assertDomainError } from "../support/fixtures.mjs";
import { createNoteEnvironment, issuedSaleInvoice, noteInput } from "../support/notes-fixtures.mjs";

function noteMessages(env, topic) {
  return env.invoicing.outboxMessages.filter((message) => message.topic === topic);
}

test("credit notes: partial and total credits preserve snapshots, obligations and outbox", async () => {
  const env = createNoteEnvironment();
  await issuedSaleInvoice(env, { invoiceId: "inv-1", saleId: "sale-1" });
  await DocumentSeriesCommands.register(env.invoicing.documentSeriesWriter, {
    id: "credit-series",
    documentType: "sale-credit-note",
    seriesCode: "NC",
    numbering: "internal",
  });
  const usageBefore = env.invoicing.usages.get("sale\u0000sale-1\u0000l1");
  const invoiceBefore = await env.invoicing.invoiceReader.findById("inv-1");

  const first = await env.transaction(() =>
    NoteCommands.issueCreditNote(
      env.context,
      noteInput({
        id: "cn-1",
        seriesId: "credit-series",
        invoiceId: "inv-1",
        amount: amount("5.00"),
        dueDate: "2026-04-10",
        idempotencyKey: "cn-key-1",
      }),
    ),
  );
  assert.equal(first.id, "cn-1");
  assert.equal(first.kind, "credit");
  assert.equal(first.status, "issued");
  assert.equal(first.direction, "sale");
  assert.equal(first.sourceInvoiceId, "inv-1");
  assert.equal(first.seriesId, "credit-series");
  assert.equal(first.number, 1);
  assert.equal(first.issuedAt.toISOString(), "2026-03-15T12:00:00.000Z");
  assert.equal(first.accountingDate, "2026-03-15");
  assert.equal(first.reason, "returned goods");
  assert.equal(first.actorId, "actor-1");
  assert.equal(first.totals.total.minorUnits, 500n);
  assert.equal(first.totals.net.minorUnits + first.totals.taxes.minorUnits, 500n);
  assert.equal(first.lines.length, 1);
  assert.equal(first.lines[0].invoiceLineId, "il-1");
  assert.equal(first.lines[0].amount.minorUnits, 500n);
  assert.equal(first.lines[0].sourceLineTotal.minorUnits, 1089n);
  assert.equal(first.lines[0].snapshot.taxes[0].definition.rate.toDecimal(), "0.21");
  assert.equal(first.lines[0].taxes[0].rate.toDecimal(), "0.21");
  assert.equal(first.lines[0].taxes.length, 1);

  const obligations = await ObligationQueries.list(env.invoicing.obligationReader, {
    limit: 10,
  });
  const creditObligation = obligations.items.find((entry) => entry.kind === "credit-note");
  assert.equal(creditObligation.id, "cn-1#1");
  assert.equal(creditObligation.noteId, "cn-1");
  assert.equal(creditObligation.invoiceId, null);
  assert.equal(creditObligation.direction, "receivable");
  assert.equal(creditObligation.partyId, "party-1");
  assert.equal(creditObligation.amount.minorUnits, 500n);
  assert.equal(creditObligation.dueDate, "2026-04-10");

  const creditMessages = noteMessages(env, "billing.credit-note-issued");
  assert.equal(creditMessages.length, 1);
  const message = creditMessages[0];
  assert.equal(message.aggregateId, "cn-1");
  assert.equal(message.idempotencyKey, "credit-note:cn-1:issued");
  assert.equal(message.payload.payloadVersion, 1);
  assert.equal(message.payload.kind, "credit");
  assert.equal(message.payload.direction, "sale");
  assert.equal(message.payload.sourceInvoiceId, "inv-1");
  assert.equal(message.payload.reason, "returned goods");
  assert.equal(message.payload.actorId, "actor-1");
  assert.equal(message.payload.obligations.length, 1);
  assert.equal(message.payload.obligations[0].id, "cn-1#1");
  assert.equal(message.payload.lines[0].taxes[0].rate, "0.21");

  assert.equal(env.invoicing.usages.get("sale\u0000sale-1\u0000l1"), usageBefore);
  assert.equal(
    (await env.invoicing.invoiceReader.findById("inv-1")).totals.total.minorUnits,
    invoiceBefore.totals.total.minorUnits,
  );

  const second = await env.transaction(() =>
    NoteCommands.issueCreditNote(
      env.context,
      noteInput({
        id: "cn-2",
        seriesId: "credit-series",
        invoiceId: "inv-1",
        amount: amount("5.89"),
        dueDate: "2026-04-10",
        idempotencyKey: "cn-key-2",
      }),
    ),
  );
  assert.equal(second.number, 2);
  assert.equal(second.totals.total.minorUnits, 589n);
  assert.equal(
    first.totals.net.minorUnits +
      second.totals.net.minorUnits +
      first.totals.taxes.minorUnits +
      second.totals.taxes.minorUnits,
    1089n,
  );
  assert.equal(
    (await ObligationQueries.list(env.invoicing.obligationReader, { limit: 10 })).items.filter(
      (entry) => entry.kind === "credit-note",
    ).length,
    2,
  );
  assert.equal(noteMessages(env, "billing.credit-note-issued").length, 2);

  const replay = await env.transaction(() =>
    NoteCommands.issueCreditNote(
      env.context,
      noteInput({
        id: "cn-1",
        seriesId: "credit-series",
        invoiceId: "inv-1",
        amount: amount("5.00"),
        dueDate: "2026-04-10",
        idempotencyKey: "cn-key-1",
      }),
    ),
  );
  assert.equal(replay.id, "cn-1");
  assert.equal(env.notes.stats.noteInserts, 2);
  assert.equal(noteMessages(env, "billing.credit-note-issued").length, 2);

  await assert.rejects(
    () =>
      env.transaction(() =>
        NoteCommands.issueCreditNote(
          env.context,
          noteInput({
            id: "cn-1",
            seriesId: "credit-series",
            invoiceId: "inv-1",
            amount: amount("1.00"),
            dueDate: "2026-04-10",
            idempotencyKey: "cn-key-1",
          }),
        ),
      ),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );

  await assert.rejects(
    () =>
      env.transaction(() =>
        NoteCommands.issueCreditNote(
          env.context,
          noteInput({
            id: "cn-3",
            seriesId: "credit-series",
            invoiceId: "inv-1",
            amount: amount("0.01"),
            idempotencyKey: "cn-key-3",
          }),
        ),
      ),
    (error) => assertDomainError(error, "NoteOverCreditError", NoteError),
  );
  assert.equal(env.notes.notes.size, 2);
  assert.equal(noteMessages(env, "billing.credit-note-issued").length, 2);

  const page = await NoteQueries.list(env.notes.noteReader, {
    limit: 1,
    kind: "credit",
    direction: "sale",
    sourceInvoiceId: "inv-1",
  });
  assert.deepEqual(
    page.items.map((entry) => entry.id),
    ["cn-1"],
  );
  assert.equal(page.nextCursor, "cn-1");
  const fetched = await NoteQueries.get(env.notes.noteReader, "cn-1");
  assert.equal(fetched.id, "cn-1");
});
