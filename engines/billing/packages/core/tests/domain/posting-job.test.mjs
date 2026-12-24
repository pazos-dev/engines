import test from "node:test";
import assert from "node:assert/strict";

import { IntegrationError, PostingJob, PostingJobLine, postingFactId } from "../../dist/index.js";
import { UYU, amount } from "../support/fixtures.mjs";

function job(overrides = {}) {
  const documentKind = overrides.documentKind ?? "sale-invoice";
  const documentId = overrides.documentId ?? "fact-1";
  return new PostingJob({
    factId: overrides.factId ?? postingFactId(documentKind, documentId),
    documentId,
    documentKind,
    accountingDate: overrides.accountingDate ?? "2026-03-15",
    currency: overrides.currency ?? UYU,
    rates: overrides.rates ?? [],
    description: overrides.description ?? "Sale invoice fact-1",
    lines: overrides.lines ?? [
      new PostingJobLine({
        role: "accounts-receivable",
        side: "debit",
        amount: amount("10.89"),
      }),
      new PostingJobLine({
        role: "sales-revenue",
        side: "credit",
        amount: amount("9.00"),
      }),
      new PostingJobLine({
        role: "output-tax",
        side: "credit",
        amount: amount("1.89"),
        description: "IVA21 IVA 21%",
      }),
    ],
    ...(overrides.status === undefined ? {} : { status: overrides.status }),
    ...(overrides.attempts === undefined ? {} : { attempts: overrides.attempts }),
    ...(overrides.lastError === undefined ? {} : { lastError: overrides.lastError }),
    ...(overrides.entryId === undefined ? {} : { entryId: overrides.entryId }),
  });
}

test("posting job: validates balanced lines, immutability and state transitions", async () => {
  const initial = job();
  assert.equal(initial.status, "pending");
  assert.equal(initial.attempts, 0);
  assert.equal(initial.entryId, null);
  assert.equal(initial.lastError, null);
  assert.ok(Object.isFrozen(initial));
  assert.ok(Object.isFrozen(initial.lines));
  assert.ok(Object.isFrozen(initial.lines[0]));
  assert.equal(initial.factId, "sale-invoice:fact-1");
  assert.equal(initial.documentId, "fact-1");
  assert.equal(
    job({ documentKind: "sale-credit-note", documentId: "fact-1" }).factId,
    postingFactId("sale-credit-note", "fact-1"),
  );
  assert.throws(
    () => job({ factId: "wrong-fact-id" }),
    (error) =>
      error instanceof IntegrationError && error.name === "InvalidPostingFactIdentityError",
  );

  assert.throws(
    () =>
      job({
        lines: [
          new PostingJobLine({
            role: "accounts-receivable",
            side: "debit",
            amount: amount("10.00"),
          }),
          new PostingJobLine({
            role: "sales-revenue",
            side: "credit",
            amount: amount("9.99"),
          }),
        ],
      }),
    (error) => error instanceof IntegrationError && error.name === "UnbalancedPostingJobError",
  );
  assert.throws(
    () =>
      new PostingJobLine({
        role: "unknown-role",
        side: "debit",
        amount: amount("1.00"),
      }),
    (error) => error instanceof IntegrationError && error.name === "InvalidPostingLineError",
  );
  assert.throws(
    () =>
      new PostingJobLine({
        role: "accounts-receivable",
        side: "debit",
        amount: amount("0.00"),
      }),
    (error) => error instanceof IntegrationError && error.name === "InvalidPostingLineError",
  );

  const failed = initial.fail("contabilidad unavailable");
  assert.equal(failed.status, "failed");
  assert.equal(failed.attempts, 1);
  assert.equal(failed.lastError, "contabilidad unavailable");
  assert.equal(initial.status, "pending");
  assert.throws(
    () => failed.fail("again"),
    (error) => error instanceof IntegrationError && error.name === "InvalidPostingTransitionError",
  );

  const retried = failed.retry();
  assert.equal(retried.status, "pending");
  assert.equal(retried.attempts, 1);
  assert.equal(retried.lastError, "contabilidad unavailable");
  assert.throws(
    () => retried.retry(),
    (error) => error instanceof IntegrationError && error.name === "InvalidPostingTransitionError",
  );

  const posted = retried.post("fact-1");
  assert.equal(posted.status, "posted");
  assert.equal(posted.entryId, "fact-1");
  assert.equal(posted.attempts, 1);
  assert.equal(posted.lastError, null);
  assert.equal(posted.post("fact-1").entryId, "fact-1");
  assert.throws(
    () => posted.post("other-entry"),
    (error) => error instanceof IntegrationError && error.name === "PostingEntryConflictError",
  );
  assert.throws(
    () => posted.fail("late failure"),
    (error) => error instanceof IntegrationError && error.name === "InvalidPostingTransitionError",
  );
  assert.throws(
    () => posted.retry(),
    (error) => error instanceof IntegrationError && error.name === "InvalidPostingTransitionError",
  );
  assert.throws(
    () => failed.post("fact-1"),
    (error) => error instanceof IntegrationError && error.name === "InvalidPostingTransitionError",
  );
});
