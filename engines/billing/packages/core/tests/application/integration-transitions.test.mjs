import test from "node:test";
import assert from "node:assert/strict";

import {
  IntegrationCommands,
  IntegrationError,
  IntegrationQueries,
  PostingJob,
  PostingJobLine,
  postingFactId,
} from "../../dist/index.js";
import { UYU, amount } from "../support/fixtures.mjs";
import { createFakePosting } from "../support/integration-fakes.mjs";
import { FULL_ACCOUNTS, postingMessages } from "../support/integration-app.mjs";
import { createNoteEnvironment, issuedSaleInvoice } from "../support/notes-fixtures.mjs";

const INV_FACT = postingFactId("sale-invoice", "inv-1");

test("posting mapping: set, incomplete mapping error and public dispatch shape", async () => {
  const env = createNoteEnvironment();
  await issuedSaleInvoice(env, { invoiceId: "inv-1", saleId: "sale-1" });
  const reader = env.invoicing.postingJobReader;
  const mappingWriter = env.invoicing.accountingMappingWriter;
  const mappingReader = env.invoicing.accountingMappingReader;
  const jobBefore = await IntegrationQueries.getPostingJob(reader, INV_FACT);
  assert.equal(jobBefore.status, "pending");

  await IntegrationCommands.setAccountingMapping(mappingWriter, {
    ledgerId: "ledger-1",
    journalId: "journal-1",
    accounts: {
      "accounts-receivable": "acc-ar",
      "sales-revenue": "acc-sales",
    },
  });
  await assert.rejects(
    () => IntegrationQueries.getPostingDispatch(reader, mappingReader, INV_FACT),
    (error) =>
      error instanceof IntegrationError && error.name === "AccountingMappingIncompleteError",
  );
  const unchanged = await IntegrationQueries.getPostingJob(reader, INV_FACT);
  assert.equal(unchanged.status, "pending");
  assert.equal(unchanged.attempts, 0);

  await IntegrationCommands.setAccountingMapping(mappingWriter, {
    ledgerId: "ledger-1",
    journalId: "journal-1",
    accounts: FULL_ACCOUNTS,
  });
  const dispatch = await IntegrationQueries.getPostingDispatch(reader, mappingReader, INV_FACT);
  assert.equal(dispatch.entryId, INV_FACT);
  assert.equal(typeof dispatch.idempotencyKey, "string");
  assert.ok(dispatch.idempotencyKey.length > 0);
  assert.equal(dispatch.ledgerId, "ledger-1");
  assert.equal(dispatch.journalId, "journal-1");
  assert.equal(dispatch.accountingDate, "2026-03-15");
  assert.equal(dispatch.description, jobBefore.description);
  assert.equal(dispatch.lines.length, 3);
  assert.deepEqual(
    dispatch.lines.map((line) => [line.accountId, line.side, line.amount.minorUnits]),
    [
      ["acc-ar", "debit", 1089n],
      ["acc-sales", "credit", 900n],
      ["acc-output-tax", "credit", 189n],
    ],
  );
  assert.equal(new Set(dispatch.lines.map((line) => line.lineId)).size, 3);
  assert.equal(dispatch.lines[0].lineId.length > 0, true);
  assert.equal(dispatch.rates, undefined);

  const again = await IntegrationQueries.getPostingDispatch(reader, mappingReader, INV_FACT);
  assert.equal(again.entryId, dispatch.entryId);
  assert.equal(again.idempotencyKey, dispatch.idempotencyKey);

  assert.equal(await IntegrationQueries.getPostingDispatch(reader, mappingReader, "missing"), null);

  const bare = createFakePosting();
  assert.equal(
    await IntegrationQueries.getPostingDispatch(
      bare.postingJobReader,
      bare.accountingMappingReader,
      INV_FACT,
    ),
    null,
  );
});

test("posting transitions: success replay, entry conflict, failure, retry outbox and response loss", async () => {
  const env = createNoteEnvironment();
  await issuedSaleInvoice(env, { invoiceId: "inv-1", saleId: "sale-1" });
  await IntegrationCommands.setAccountingMapping(env.invoicing.accountingMappingWriter, {
    ledgerId: "ledger-1",
    journalId: "journal-1",
    accounts: FULL_ACCOUNTS,
  });
  const reader = env.invoicing.postingJobReader;
  const writer = env.invoicing.postingJobWriter;
  const queryReader = env.invoicing.accountingMappingReader;
  const outbox = env.invoicing.outbox;
  const initialDispatch = await IntegrationQueries.getPostingDispatch(
    reader,
    queryReader,
    INV_FACT,
  );

  const initialMessages = postingMessages(env.invoicing);
  assert.equal(initialMessages.length, 1);
  assert.equal(initialMessages[0].aggregateId, INV_FACT);
  assert.equal(initialMessages[0].payload.payloadVersion, 1);
  assert.equal(initialMessages[0].payload.factId, INV_FACT);
  assert.match(initialMessages[0].idempotencyKey, /attempt:1$/);

  const failed = await IntegrationCommands.recordPostingFailure(
    reader,
    writer,
    INV_FACT,
    "accounting timeout",
  );
  assert.equal(failed.status, "failed");
  assert.equal(failed.attempts, 1);
  assert.equal(failed.lastError, "accounting timeout");
  assert.equal(failed.entryId, null);

  const dispatchAfterFailure = await IntegrationQueries.getPostingDispatch(
    reader,
    queryReader,
    INV_FACT,
  );
  assert.equal(dispatchAfterFailure.entryId, initialDispatch.entryId);
  assert.equal(dispatchAfterFailure.idempotencyKey, initialDispatch.idempotencyKey);

  const retried = await IntegrationCommands.retryPosting(reader, writer, outbox, INV_FACT);
  assert.equal(retried.status, "pending");
  assert.equal(retried.attempts, 1);
  assert.equal(retried.lastError, "accounting timeout");
  const afterRetryMessages = postingMessages(env.invoicing);
  assert.equal(afterRetryMessages.length, 2);
  assert.notEqual(afterRetryMessages[1].idempotencyKey, afterRetryMessages[0].idempotencyKey);
  assert.match(afterRetryMessages[1].idempotencyKey, /attempt:2$/);
  assert.equal(afterRetryMessages[1].aggregateId, INV_FACT);
  assert.equal(afterRetryMessages[1].payload.entryId, initialDispatch.entryId);

  await assert.rejects(
    () => IntegrationCommands.retryPosting(reader, writer, outbox, INV_FACT),
    (error) => error instanceof IntegrationError && error.name === "InvalidPostingTransitionError",
  );
  assert.equal(postingMessages(env.invoicing).length, 2);

  const transitionsBefore = env.invoicing.posting.stats.transitions;
  const posted = await IntegrationCommands.recordPostingSuccess(reader, writer, INV_FACT, INV_FACT);
  assert.equal(posted.status, "posted");
  assert.equal(posted.entryId, INV_FACT);
  assert.equal(posted.attempts, 1);
  assert.equal(posted.lastError, null);
  const replay = await IntegrationCommands.recordPostingSuccess(reader, writer, INV_FACT, INV_FACT);
  assert.equal(replay.status, "posted");
  assert.equal(replay.entryId, INV_FACT);
  assert.equal(env.invoicing.posting.stats.transitions, transitionsBefore + 1);

  await assert.rejects(
    () => IntegrationCommands.recordPostingSuccess(reader, writer, INV_FACT, "other-entry"),
    (error) => error instanceof IntegrationError && error.name === "PostingEntryConflictError",
  );
  await assert.rejects(
    () => IntegrationCommands.recordPostingFailure(reader, writer, INV_FACT, "late failure"),
    (error) => error instanceof IntegrationError && error.name === "InvalidPostingTransitionError",
  );
  await assert.rejects(
    () => IntegrationCommands.retryPosting(reader, writer, outbox, INV_FACT),
    (error) => error instanceof IntegrationError && error.name === "InvalidPostingTransitionError",
  );

  const finalDispatch = await IntegrationQueries.getPostingDispatch(reader, queryReader, INV_FACT);
  assert.equal(finalDispatch.entryId, initialDispatch.entryId);
  assert.equal(finalDispatch.idempotencyKey, initialDispatch.idempotencyKey);
});

test("posting queries: keyset pagination and status/kind/document filters", async () => {
  const posting = createFakePosting();
  const make = (documentId, overrides = {}) => {
    const actualDocumentId = overrides.documentId ?? documentId;
    const documentKind = overrides.documentKind ?? "sale-invoice";
    const factId = overrides.factId ?? postingFactId(documentKind, actualDocumentId);
    return new PostingJob({
      factId,
      documentId: actualDocumentId,
      documentKind,
      status: overrides.status ?? "pending",
      attempts: overrides.attempts ?? 0,
      lastError: overrides.lastError ?? null,
      entryId: overrides.entryId ?? null,
      accountingDate: "2026-03-15",
      currency: UYU,
      rates: [],
      description: `Fact ${factId}`,
      lines: [
        new PostingJobLine({
          role: "accounts-receivable",
          side: "debit",
          amount: amount("10.00"),
        }),
        new PostingJobLine({
          role: "sales-revenue",
          side: "credit",
          amount: amount("10.00"),
        }),
      ],
    });
  };
  await posting.postingJobWriter.insert(make("job-a"));
  await posting.postingJobWriter.insert(
    make("job-b", { documentKind: "purchase-invoice", documentId: "doc-2" }),
  );
  await posting.postingJobWriter.insert(make("job-c"));
  await posting.postingJobWriter.insert(make("job-d"));

  const first = await IntegrationQueries.listPostingJobs(posting.postingJobReader, { limit: 2 });
  assert.deepEqual(
    first.items.map((job) => job.factId),
    ["purchase-invoice:doc-2", "sale-invoice:job-a"],
  );
  assert.equal(first.nextCursor, "sale-invoice:job-a");
  const second = await IntegrationQueries.listPostingJobs(posting.postingJobReader, {
    limit: 2,
    after: first.nextCursor,
  });
  assert.deepEqual(
    second.items.map((job) => job.factId),
    ["sale-invoice:job-c", "sale-invoice:job-d"],
  );
  assert.equal(second.nextCursor, null);

  const byKind = await IntegrationQueries.listPostingJobs(posting.postingJobReader, {
    limit: 10,
    documentKind: "purchase-invoice",
  });
  assert.deepEqual(
    byKind.items.map((job) => job.factId),
    ["purchase-invoice:doc-2"],
  );
  const byDocument = await IntegrationQueries.listPostingJobs(posting.postingJobReader, {
    limit: 10,
    documentId: "doc-2",
  });
  assert.deepEqual(
    byDocument.items.map((job) => job.factId),
    ["purchase-invoice:doc-2"],
  );
  const byStatus = await IntegrationQueries.listPostingJobs(posting.postingJobReader, {
    limit: 10,
    status: "posted",
  });
  assert.deepEqual(byStatus.items, []);
  await assert.rejects(
    () => IntegrationQueries.listPostingJobs(posting.postingJobReader, { limit: 0 }),
    (error) => error.name === "InvalidPageLimitError",
  );
});
