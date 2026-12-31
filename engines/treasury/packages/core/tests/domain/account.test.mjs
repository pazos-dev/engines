import test from "node:test";
import assert from "node:assert/strict";

import {
  Account,
  AccountError,
  AccountId,
  ACCOUNT_KINDS,
  ACCOUNT_STATES,
} from "../../dist/index.js";
import { assertDomainError, USD } from "../support/fixtures.mjs";

test("account: creates a single immutable aggregate with kind, currency, state and reference", () => {
  const cash = new Account({
    id: "account-cash-1",
    kind: "cash",
    currency: USD,
    accountingReference: "ledger-cash-1",
  });
  const bank = new Account({ id: "account-bank-1", kind: "bank", currency: USD });

  assert.deepEqual([...ACCOUNT_KINDS], ["cash", "bank"]);
  assert.deepEqual([...ACCOUNT_STATES], ["active", "closed"]);
  assert.equal(cash.kind, "cash");
  assert.equal(cash.currency.code, "USD");
  assert.equal(cash.state, "active");
  assert.equal(cash.accountingReference, "ledger-cash-1");
  assert.equal(bank.accountingReference, null);
  assert.ok(cash.id instanceof AccountId);
  assert.ok(cash.equals(new Account({ id: "account-cash-1", kind: "bank", currency: USD })));
  assert.ok(!cash.equals(bank));
  assert.ok(Object.isFrozen(cash));
  assert.throws(() => {
    cash.state = "closed";
  }, TypeError);
});

test("account: close returns a new closed snapshot and closing twice fails", () => {
  const account = new Account({ id: "account-1", kind: "cash", currency: USD });
  const closed = account.close();

  assert.equal(account.state, "active");
  assert.equal(closed.state, "closed");
  assert.ok(account.equals(closed));
  assertDomainError(() => closed.close(), "AccountAlreadyClosedError", AccountError);
});

test("account: rejects invalid identity, kind, state, currency and reference", () => {
  assertDomainError(
    () => new Account({ id: " ", kind: "cash", currency: USD }),
    "InvalidAccountIdError",
    AccountError,
  );
  assertDomainError(
    () => new Account({ id: "account-1", kind: "wallet", currency: USD }),
    "InvalidAccountKindError",
    AccountError,
  );
  assertDomainError(
    () =>
      new Account({
        id: "account-1",
        kind: "cash",
        currency: USD,
        state: "frozen",
      }),
    "InvalidAccountStateError",
    AccountError,
  );
  assertDomainError(
    () => new Account({ id: "account-1", kind: "cash", currency: "USD" }),
    "InvalidAccountCurrencyError",
    AccountError,
  );
  assertDomainError(
    () =>
      new Account({
        id: "account-1",
        kind: "bank",
        currency: USD,
        accountingReference: " ",
      }),
    "InvalidAccountAccountingReferenceError",
    AccountError,
  );
});
