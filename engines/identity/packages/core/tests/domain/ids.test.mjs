import assert from "node:assert/strict";
import test from "node:test";

import {
  CompanyId,
  CompanyIdError,
  SessionId,
  SessionIdError,
  UserId,
  UserIdError,
} from "../../dist/index.js";

test("an identity or company id is opaque and gets trimmed", () => {
  assert.equal(new UserId("  u-1  ").value, "u-1");
  assert.equal(new CompanyId(" c-1 ").value, "c-1");
  assert.equal(new SessionId(" s-1 ").value, "s-1");
});

test("an id compares by value and prints as its value", () => {
  assert.ok(new UserId("u-1").equals(new UserId(" u-1 ")));
  assert.ok(!new UserId("u-1").equals(new UserId("u-2")));
  assert.ok(new CompanyId("c-1").equals(new CompanyId("c-1")));
  assert.ok(new SessionId("s-1").equals(new SessionId(" s-1 ")));
  assert.ok(!new SessionId("s-1").equals(new SessionId("s-2")));
  assert.equal(String(new UserId("u-1")), "u-1");
  assert.equal(String(new SessionId("s-1")), "s-1");
});

test("an id that is not text with content is rejected", () => {
  for (const value of ["", "   ", null, undefined, 7]) {
    assert.throws(
      () => new UserId(value),
      (error) => {
        assert.ok(error instanceof UserIdError);
        assert.equal(error.name, "InvalidUserIdError");
        return true;
      },
    );
    assert.throws(
      () => new CompanyId(value),
      (error) => {
        assert.ok(error instanceof CompanyIdError);
        assert.equal(error.name, "InvalidCompanyIdError");
        return true;
      },
    );
    assert.throws(
      () => new SessionId(value),
      (error) => {
        assert.ok(error instanceof SessionIdError);
        assert.equal(error.name, "InvalidSessionIdError");
        return true;
      },
    );
  }
});

test("an id is frozen", () => {
  const id = new UserId("u-1");
  assert.throws(() => {
    id.value = "u-2";
  }, TypeError);

  const sessionId = new SessionId("s-1");
  assert.throws(() => {
    sessionId.value = "s-2";
  }, TypeError);
});
