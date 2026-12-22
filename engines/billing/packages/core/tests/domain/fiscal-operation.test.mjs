import test from "node:test";
import assert from "node:assert/strict";

import { FiscalError, FiscalOperation, FiscalSetting } from "../../dist/index.js";

function operation(overrides = {}) {
  return new FiscalOperation({
    operationId: overrides.operationId ?? overrides.documentId ?? "doc-1",
    documentId: overrides.documentId ?? "doc-1",
    documentKind: overrides.documentKind ?? "sale-invoice",
    status: overrides.status ?? "pending",
    attempts: overrides.attempts ?? 0,
    lastError: overrides.lastError ?? null,
    authorizationCode: overrides.authorizationCode ?? null,
    authorizedAt: overrides.authorizedAt ?? null,
    fiscalNumber: overrides.fiscalNumber ?? null,
    rejectionCode: overrides.rejectionCode ?? null,
    evidence: overrides.evidence ?? null,
  });
}

test("fiscal operation: states freeze their invariants and reject inconsistent shapes", () => {
  const pending = operation();
  assert.equal(Object.isFrozen(pending), true);
  assert.equal(pending.status, "pending");
  assert.throws(
    () => operation({ status: "not-required", attempts: 1 }),
    (error) => error instanceof FiscalError && error.name === "InvalidFiscalOperationError",
  );
  assert.throws(
    () => operation({ status: "authorized" }),
    (error) => error instanceof FiscalError && error.name === "InvalidFiscalOperationError",
  );
  assert.throws(
    () => operation({ operationId: "other", documentId: "doc-1" }),
    (error) => error instanceof FiscalError && error.name === "InvalidFiscalOperationIdError",
  );
  assert.throws(
    () => operation({ status: "rejected" }),
    (error) => error instanceof FiscalError && error.name === "InvalidFiscalOperationError",
  );
});

test("fiscal operation: transitions are explicit, replayable and conflict on different results", () => {
  const pending = operation();
  assert.throws(
    () =>
      pending.authorize({
        authorizationCode: "A-1",
        authorizedAt: new Date("2026-03-16T10:00:00.000Z"),
        fiscalNumber: 1,
      }),
    (error) => error instanceof FiscalError && error.name === "InvalidFiscalTransitionError",
  );

  const requesting = pending.markRequesting();
  assert.equal(requesting.status, "requesting");
  assert.equal(requesting.attempts, 0);
  assert.equal(requesting.markRequesting(), requesting);
  const attempted = requesting.beginAttempt();
  assert.equal(attempted.attempts, 1);
  const timedOut = attempted.recordPending("adapter timeout");
  assert.equal(timedOut.status, "requesting");
  assert.equal(timedOut.attempts, 1);
  assert.equal(timedOut.lastError, "adapter timeout");

  const at = new Date("2026-03-16T10:00:00.000Z");
  const authorized = timedOut.authorize({
    authorizationCode: "A-1",
    authorizedAt: at,
    fiscalNumber: 7,
    evidence: { provider: "fake", payload: { signature: "ok" } },
  });
  assert.equal(authorized.status, "authorized");
  assert.equal(authorized.lastError, null);
  assert.equal(authorized.fiscalNumber, 7);
  assert.equal(authorized.authorizationCode, "A-1");
  assert.equal(Object.isFrozen(authorized.evidence), true);
  assert.equal(Object.isFrozen(authorized.evidence.payload), true);
  const replay = authorized.authorize({
    authorizationCode: "A-1",
    authorizedAt: new Date(at.getTime()),
    fiscalNumber: 7,
    evidence: { payload: { signature: "ok" }, provider: "fake" },
  });
  assert.equal(replay, authorized);
  assert.throws(
    () =>
      authorized.authorize({
        authorizationCode: "A-2",
        authorizedAt: at,
        fiscalNumber: 7,
        evidence: { provider: "fake", payload: { signature: "ok" } },
      }),
    (error) => error instanceof FiscalError && error.name === "FiscalResultConflictError",
  );
  assert.throws(
    () => authorized.reject({ reason: "late rejection" }),
    (error) => error instanceof FiscalError && error.name === "FiscalResultConflictError",
  );
  assert.throws(
    () => authorized.markRequesting(),
    (error) => error instanceof FiscalError && error.name === "InvalidFiscalTransitionError",
  );

  const rejected = attempted.reject({ reason: "invalid taxpayer", code: "E01" });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.lastError, "invalid taxpayer");
  assert.equal(rejected.rejectionCode, "E01");
  assert.equal(rejected.fiscalNumber, null);
  assert.equal(rejected.reject({ reason: "invalid taxpayer", code: "E01" }), rejected);
  assert.throws(
    () => rejected.reject({ reason: "other reason", code: "E01" }),
    (error) => error instanceof FiscalError && error.name === "FiscalResultConflictError",
  );
  assert.throws(
    () => rejected.authorize({ authorizationCode: "A-1", authorizedAt: at, fiscalNumber: 1 }),
    (error) => error instanceof FiscalError && error.name === "FiscalResultConflictError",
  );
});

test("fiscal operation: evidence rejects secret-like keys and non-JSON values", () => {
  const requesting = operation().markRequesting();
  assert.throws(
    () => requesting.reject({ reason: "bad", evidence: { token: "secret" } }),
    (error) => error instanceof FiscalError && error.name === "InvalidFiscalEvidenceError",
  );
  assert.throws(
    () => requesting.reject({ reason: "bad", evidence: { nested: () => true } }),
    (error) => error instanceof FiscalError && error.name === "InvalidFiscalEvidenceError",
  );
  assert.throws(
    () =>
      new FiscalOperation({
        operationId: "doc-1",
        documentId: "doc-1",
        documentKind: "sale-invoice",
        status: "pending",
        evidence: { provider: "fake" },
      }),
    (error) => error instanceof FiscalError && error.name === "InvalidFiscalOperationError",
  );
});

test("fiscal setting: document kind is validated and the setting freezes", () => {
  const setting = new FiscalSetting({ documentKind: "sale-invoice", fiscalRequired: true });
  assert.equal(Object.isFrozen(setting), true);
  assert.equal(setting.fiscalRequired, true);
  assert.throws(
    () => new FiscalSetting({ documentKind: "other", fiscalRequired: true }),
    (error) => error instanceof FiscalError && error.name === "InvalidFiscalDocumentKindError",
  );
  assert.throws(
    () => new FiscalSetting({ documentKind: "sale-invoice", fiscalRequired: "yes" }),
    (error) => error instanceof FiscalError && error.name === "InvalidFiscalSettingError",
  );
});
