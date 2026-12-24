import test from "node:test";
import assert from "node:assert/strict";

import {
  DocumentSeriesCommands,
  NoteCommands,
  NoteError,
  ObligationQueries,
  Return,
  ReturnLine,
} from "../../dist/index.js";
import { amount, assertDomainError } from "../support/fixtures.mjs";
import {
  createNoteEnvironment,
  dec,
  issuedPurchaseInvoice,
  issuedSaleInvoice,
  noteInput,
} from "../support/notes-fixtures.mjs";

function noteMessages(env, topic) {
  return env.invoicing.outboxMessages.filter((message) => message.topic === topic);
}

test("debit notes: have no credit cap, create obligations and adjust purchase cost", async () => {
  const env = createNoteEnvironment();
  await issuedPurchaseInvoice(env, { invoiceId: "pinv-1", purchaseId: "purchase-1" });

  const debit = await env.transaction(() =>
    NoteCommands.issueDebitNote(
      env.context,
      noteInput({
        id: "dn-1",
        invoiceId: "pinv-1",
        amount: amount("20.00"),
        reason: "freight surcharge",
        actorId: "buyer-1",
        dueDate: "2026-04-20",
        idempotencyKey: "dn-key-1",
      }),
    ),
  );
  assert.equal(debit.kind, "debit");
  assert.equal(debit.direction, "purchase");
  assert.equal(debit.supplierVoucher.typeCode, "CFE");
  assert.equal(debit.supplierVoucher.number, "000123");
  assert.equal(debit.totals.total.minorUnits, 2000n);

  const obligation = (
    await ObligationQueries.list(env.invoicing.obligationReader, { limit: 10 })
  ).items.find((entry) => entry.kind === "debit-note");
  assert.equal(obligation.id, "dn-1#1");
  assert.equal(obligation.noteId, "dn-1");
  assert.equal(obligation.direction, "payable");
  assert.equal(obligation.partyId, "supplier-1");
  assert.equal(obligation.amount.minorUnits, 2000n);

  const messages = noteMessages(env, "billing.debit-note-issued");
  assert.equal(messages.length, 1);
  assert.equal(messages[0].payload.payloadVersion, 1);
  assert.equal(messages[0].payload.kind, "debit");
  assert.equal(messages[0].payload.direction, "purchase");
  assert.equal(messages[0].payload.lines[0].amount, "20.00");

  const cost = noteMessages(env, "billing.cost-recorded").find((entry) =>
    entry.aggregateId.startsWith("dn-1"),
  );
  const costPortion =
    debit.lines[0].net.minorUnits +
    debit.lines[0].taxes
      .filter((tax) => tax.purchaseTreatment === "cost")
      .reduce((sum, tax) => sum + tax.amount.minorUnits, 0n);
  assert.equal(cost.payload.kind, "purchase-debit-note");
  assert.equal(cost.payload.delta.minorUnits, costPortion.toString());
  assert.equal(cost.payload.lines[0].purchaseId, "purchase-1");
  assert.equal(cost.payload.lines[0].purchaseLineId, "l1");
  assert.equal(BigInt(cost.payload.lines[0].delta.minorUnits), costPortion);

  const credit = await env.transaction(() =>
    NoteCommands.issueCreditNote(
      env.context,
      noteInput({
        id: "cn-p-1",
        invoiceId: "pinv-1",
        amount: amount("12.30"),
        reason: "price correction",
        actorId: "buyer-1",
        idempotencyKey: "cn-p-key-1",
      }),
    ),
  );
  assert.equal(credit.supplierVoucher.typeCode, "CFE");
  const creditCost = noteMessages(env, "billing.cost-recorded").find(
    (entry) => entry.aggregateId === "cn-p-1",
  );
  assert.equal(creditCost.payload.kind, "purchase-credit-note");
  assert.equal(creditCost.payload.delta.minorUnits, "-1020");
  assert.equal(creditCost.payload.lines[0].delta.minorUnits, "-1020");
});

test("notes: validate source invoice, reason, actor, series, return links and uniqueness", async () => {
  const env = createNoteEnvironment();
  await issuedSaleInvoice(env, { invoiceId: "inv-1", saleId: "sale-1" });
  await DocumentSeriesCommands.register(env.invoicing.documentSeriesWriter, {
    id: "debit-series",
    documentType: "sale-debit-note",
    seriesCode: "ND",
    numbering: "internal",
  });
  await assert.rejects(
    () =>
      env.transaction(() =>
        NoteCommands.issueCreditNote(env.context, noteInput({ id: "bad-reason", reason: " " })),
      ),
    (error) => assertDomainError(error, "InvalidNoteReasonError", NoteError),
  );
  await assert.rejects(
    () =>
      env.transaction(() =>
        NoteCommands.issueCreditNote(env.context, noteInput({ id: "bad-actor", actorId: "" })),
      ),
    (error) => assertDomainError(error, "InvalidNoteActorError", NoteError),
  );
  await assert.rejects(
    () =>
      env.transaction(() =>
        NoteCommands.issueCreditNote(
          env.context,
          noteInput({
            id: "wrong-series",
            seriesId: "debit-series",
            idempotencyKey: "wrong-series-key",
          }),
        ),
      ),
    (error) => error.name === "DocumentSeriesTypeMismatchError",
  );
  await assert.rejects(
    () =>
      env.transaction(() =>
        NoteCommands.issueCreditNote(
          env.context,
          noteInput({
            id: "no-line",
            lines: [{ invoiceLineId: "missing", amount: amount("1.00") }],
            idempotencyKey: "no-line-key",
          }),
        ),
      ),
    (error) => assertDomainError(error, "NoteSourceLineNotFoundError", NoteError),
  );
  await assert.rejects(
    () =>
      env.transaction(() =>
        NoteCommands.issueDebitNote(
          env.context,
          noteInput({
            id: "unknown-return",
            returnId: "ret-missing",
            idempotencyKey: "unknown-return-key",
          }),
        ),
      ),
    (error) => assertDomainError(error, "NoteReturnNotFoundError", NoteError),
  );

  const linkedReturn = new Return({
    id: "ret-1",
    direction: "customer",
    saleId: "sale-1",
    reason: "returned",
    actorId: "actor-1",
    lines: [
      new ReturnLine({
        sourceLineId: "l1",
        quantity: dec("1"),
        warehouseId: "wh-1",
        destination: "quarantine",
      }),
    ],
  });
  env.returns.add(linkedReturn);
  const linked = await env.transaction(() =>
    NoteCommands.issueCreditNote(
      env.context,
      noteInput({
        id: "cn-linked",
        returnId: "ret-1",
        amount: amount("1.00"),
        idempotencyKey: "linked-key",
      }),
    ),
  );
  assert.equal(linked.returnId, "ret-1");

  await assert.rejects(
    () =>
      env.transaction(() =>
        NoteCommands.issueCreditNote(
          env.context,
          noteInput({
            id: "cn-linked",
            amount: amount("1.00"),
            idempotencyKey: "other-key",
          }),
        ),
      ),
    (error) => assertDomainError(error, "NoteAlreadyExistsError", NoteError),
  );
});
