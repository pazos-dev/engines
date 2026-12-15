import assert from "node:assert/strict";
import test from "node:test";

import { Email, User, UserError, UserId } from "../../dist/index.js";

function aUser(props = {}) {
  return new User({ id: new UserId("u-1"), email: new Email("ana@example.com"), ...props });
}

test("a user is born active and keeps its normalized email", () => {
  const user = aUser({ email: new Email("  Ana@Example.COM ") });

  assert.equal(user.status, "active");
  assert.ok(user.isActive);
  assert.ok(!user.isSuspended);
  assert.ok(!user.isDeleted);
  assert.equal(user.email.value, "ana@example.com");
});

test("a user can be rehydrated in any of its states", () => {
  assert.equal(aUser({ status: "suspended" }).status, "suspended");
  assert.ok(aUser({ status: "deleted" }).isDeleted);
});

test("suspending and reactivating returns a new user and leaves the original alone", () => {
  const active = aUser();
  const suspended = active.suspend();

  assert.equal(suspended.status, "suspended");
  assert.equal(active.status, "active");
  assert.notEqual(suspended, active);
  assert.ok(suspended.id.equals(active.id));
  assert.equal(suspended.reactivate().status, "active");
});

test("deleting a user is terminal", () => {
  const deleted = aUser().delete();

  assert.ok(deleted.isDeleted);
  assert.equal(aUser({ status: "suspended" }).delete().status, "deleted");

  for (const transition of [
    () => deleted.suspend(),
    () => deleted.reactivate(),
    () => deleted.delete(),
  ]) {
    assert.throws(transition, (error) => {
      assert.ok(error instanceof UserError);
      assert.equal(error.name, "UserTransitionError");
      assert.match(error.message, /deleted/);
      return true;
    });
  }
});

test("the transition error names both ends", () => {
  assert.throws(
    () => aUser({ status: "deleted" }).reactivate(),
    (error) => {
      assert.match(error.message, /deleted/);
      assert.match(error.message, /active/);
      return true;
    },
  );
});

test("a user is frozen", () => {
  const user = aUser();
  assert.throws(() => {
    user.status = "deleted";
  }, TypeError);
});

test("a status that is not one of the three is rejected instead of stored", () => {
  for (const status of ["zombie", null]) {
    assert.throws(
      () => aUser({ status }),
      (error) => {
        assert.equal(error.name, "UnknownUserStatusError");
        return true;
      },
    );
  }
});

test("deleting a user anonymizes its email (D41)", () => {
  const deleted = aUser({ id: new UserId("u-7") }).delete();

  assert.ok(deleted.isDeleted);
  assert.notEqual(deleted.email.value, "ana@example.com");
  assert.match(deleted.email.value, /^deleted-/);
  assert.match(deleted.email.value, /@users\.invalid$/);
});

test("suspending and reactivating keep the email untouched", () => {
  assert.equal(aUser().suspend().email.value, "ana@example.com");
  assert.equal(aUser({ status: "suspended" }).reactivate().email.value, "ana@example.com");
});
