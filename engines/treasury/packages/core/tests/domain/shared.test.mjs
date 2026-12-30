import test from "node:test";
import assert from "node:assert/strict";

import {
  CompanyScope,
  CompanyScopeError,
  DomainError,
  IdempotencyError,
  IdempotencyLog,
  PAGE_DEFAULT_LIMIT,
  PAGE_MAX_LIMIT,
  PaginationError,
  PaginationRules,
} from "../../dist/index.js";
import { assertDomainError } from "../support/fixtures.mjs";

test("shared: company scope validates opaque company and optional actor", () => {
  const scope = new CompanyScope("company-1", "actor-1");
  assert.equal(scope.companyId, "company-1");
  assert.equal(scope.actorId, "actor-1");
  assert.ok(scope.equals(new CompanyScope("company-1", "actor-1")));
  assert.ok(!scope.equals(new CompanyScope("company-1")));
  assert.deepEqual(scope.toJSON(), { companyId: "company-1", actorId: "actor-1" });
  assert.deepEqual(CompanyScope.from({ companyId: " company-2 " }).toJSON(), {
    companyId: "company-2",
  });

  assertDomainError(() => new CompanyScope(" "), "InvalidCompanyIdError", CompanyScopeError);
  assertDomainError(
    () => new CompanyScope("company-1", " "),
    "InvalidActorIdError",
    CompanyScopeError,
  );
});

test("shared: pagination defaults, maximum limit and opaque cursor are validated", () => {
  assert.equal(PaginationRules.limit(undefined), PAGE_DEFAULT_LIMIT);
  assert.equal(PaginationRules.limit(PAGE_MAX_LIMIT), PAGE_MAX_LIMIT);
  assert.equal(PaginationRules.cursor(undefined), null);
  assert.equal(PaginationRules.cursor("cursor-token"), "cursor-token");

  assertDomainError(() => PaginationRules.limit(0), "InvalidPageLimitError", PaginationError);
  assertDomainError(
    () => PaginationRules.limit(PAGE_MAX_LIMIT + 1),
    "InvalidPageLimitError",
    PaginationError,
  );
  assertDomainError(() => PaginationRules.cursor(" "), "InvalidPageCursorError", PaginationError);
  assert.ok(new PaginationError("x", "X") instanceof DomainError);
});

test("shared: idempotency log validates keys and fingerprints", () => {
  const log = IdempotencyLog.empty();
  assertDomainError(
    () => log.resolve({ operation: "op", key: " ", fingerprint: "fp", build: () => 1 }),
    "InvalidIdempotencyKeyError",
    IdempotencyError,
  );
  assertDomainError(
    () => log.resolve({ operation: "op", key: "key", fingerprint: "", build: () => 1 }),
    "InvalidIdempotencyFingerprintError",
    IdempotencyError,
  );
});

test("shared: idempotency resolves independently per operation", () => {
  const first = IdempotencyLog.empty().resolve({
    operation: "registerPayment",
    key: "key-1",
    fingerprint: "fp-1",
    build: () => "created",
  });
  assert.equal(first.replayed, false);
  const other = first.log.resolve({
    operation: "registerReceipt",
    key: "key-1",
    fingerprint: "fp-2",
    build: () => "other",
  });
  assert.equal(other.replayed, false);
  assert.equal(other.result, "other");
  const replay = other.log.resolve({
    operation: "registerPayment",
    key: "key-1",
    fingerprint: "fp-1",
    build: () => {
      throw new Error("replay must not rebuild");
    },
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.result, "created");
  assertDomainError(
    () =>
      other.log.resolve({
        operation: "registerPayment",
        key: "key-1",
        fingerprint: "fp-other",
        build: () => "x",
      }),
    "IdempotencyKeyConflictError",
    IdempotencyError,
  );
  assert.equal(other.log.find("registerReceipt", "key-1").result, "other");
  assert.equal(first.log.find("registerReceipt", "key-1"), null);
});
