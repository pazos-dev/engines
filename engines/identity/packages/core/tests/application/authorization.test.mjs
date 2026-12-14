import assert from "node:assert/strict";
import test from "node:test";

import {
  Authorization,
  AuthorizationError,
  CompanyId,
  MembershipId,
  PermissionCatalog,
  PermissionContext,
  PermissionKey,
  UserId,
} from "../../dist/index.js";

const CATALOG = new PermissionCatalog([
  { key: "inventory.stock.read" },
  { key: "inventory.stock.transfer" },
  { key: "identity.role.manage", disableable: false },
]);

function aContext(props = {}) {
  return new PermissionContext({
    companyId: new CompanyId("c-1"),
    userId: new UserId("u-1"),
    membershipId: new MembershipId("m-1"),
    catalog: CATALOG,
    permissionKeys: ["inventory.stock.read", "inventory.stock.transfer"],
    ...props,
  });
}

test("can answers true for a permission the request context already resolved", () => {
  assert.equal(Authorization.can(aContext(), "inventory.stock.read"), true);
});

test("can answers false for a permission the membership does not have", () => {
  assert.equal(Authorization.can(aContext(), "identity.role.manage"), false);
});

test("can answers false for a key the catalog no longer registers instead of throwing", () => {
  const context = aContext({
    permissionKeys: ["inventory.stock.read", "inventory.stock.retired"],
  });

  assert.equal(Authorization.can(context, "inventory.stock.retired"), false);
});

test("can answers false for a key the company disabled", () => {
  const context = aContext({
    permissionKeys: ["inventory.stock.read"],
    disabledPermissionKeys: ["inventory.stock.read"],
  });

  assert.equal(Authorization.can(context, "inventory.stock.read"), false);
});

test("can answers false instead of throwing when the key is not a key at all", () => {
  const context = aContext();

  for (const key of [undefined, null, "", "   ", 42, {}, ["inventory.stock.read"]]) {
    assert.equal(Authorization.can(context, key), false);
  }
});

test("can and require take a validated permission key as well as plain text", () => {
  const context = aContext();

  assert.equal(Authorization.can(context, new PermissionKey("inventory.stock.read")), true);
  assert.equal(
    Authorization.require(context, new PermissionKey("inventory.stock.read")),
    undefined,
  );
});

test("require names the missing key when it comes as a validated permission key", () => {
  assert.throws(
    () => Authorization.require(aContext(), new PermissionKey("identity.role.manage")),
    {
      name: "PermissionDeniedError",
      message: /identity\.role\.manage/,
    },
  );
});

test("require passes silently when the permission is granted", () => {
  assert.equal(Authorization.require(aContext(), "inventory.stock.transfer"), undefined);
});

test("require throws an AuthorizationError naming the missing permission and nothing else", () => {
  const context = aContext();

  assert.throws(
    () => Authorization.require(context, "identity.role.manage"),
    (error) => {
      assert.ok(error instanceof AuthorizationError);
      assert.equal(error.name, "PermissionDeniedError");
      assert.match(error.message, /identity\.role\.manage/);
      // Ni el resto del conjunto, ni la compania, ni el usuario (D29).
      assert.doesNotMatch(error.message, /inventory\.stock\.read/);
      assert.doesNotMatch(error.message, /inventory\.stock\.transfer/);
      assert.doesNotMatch(error.message, /c-1/);
      assert.doesNotMatch(error.message, /u-1/);
      return true;
    },
  );
});

test("require throws for an unknown key instead of letting a stale row through", () => {
  assert.throws(() => Authorization.require(aContext(), "inventory.stock.retired"), {
    name: "PermissionDeniedError",
  });
});

test("require throws for a value that is not a permission key", () => {
  assert.throws(() => Authorization.require(aContext(), undefined), {
    name: "PermissionDeniedError",
  });
});

test("the context keeps only the keys the catalog registers, sorted", () => {
  const context = aContext({
    permissionKeys: [
      "inventory.stock.transfer",
      "inventory.stock.retired",
      "inventory.stock.read",
      "inventory.stock.read",
    ],
  });

  assert.deepEqual(context.keys(), ["inventory.stock.read", "inventory.stock.transfer"]);
});

test("a context with no permission list grants nothing", () => {
  const context = aContext({ permissionKeys: undefined });

  assert.deepEqual(context.keys(), []);
  assert.equal(Authorization.can(context, "inventory.stock.read"), false);
});

test("a context built without a membership id is a context of somebody who is not a member", () => {
  const context = aContext({ membershipId: undefined });

  assert.equal(context.membershipId, undefined);
  assert.equal(context.membershipActive, false);
  assert.equal(context.companyId.value, "c-1");
});

test("the context records whether the membership is active", () => {
  assert.equal(aContext().membershipActive, true);
  assert.equal(aContext({ membershipActive: false }).membershipActive, false);
});

test("the context refuses a malformed permission list instead of degrading it to empty", () => {
  for (const permissionKeys of [null, "inventory.stock.read", [42], [null]]) {
    assert.throws(() => aContext({ permissionKeys }), { name: "InvalidPermissionContextError" });
  }
});

test("the context refuses a malformed disabled list and a malformed membership id", () => {
  assert.throws(() => aContext({ disabledPermissionKeys: "inventory.stock.read" }), {
    name: "InvalidPermissionContextError",
  });
  assert.throws(() => aContext({ disabledPermissionKeys: [null] }), {
    name: "InvalidPermissionContextError",
  });
  assert.throws(() => aContext({ membershipId: null }), {
    name: "InvalidPermissionContextError",
  });
  assert.throws(() => aContext({ membershipActive: "yes" }), {
    name: "InvalidPermissionContextError",
  });
});

test("the context refuses to be built without a permission catalog", () => {
  assert.throws(() => aContext({ catalog: undefined }), { name: "InvalidPermissionContextError" });
  assert.throws(() => aContext({ catalog: { has: () => true } }), {
    name: "InvalidPermissionContextError",
  });
});

test("the context is frozen: nothing outside can grant itself a permission", () => {
  const context = aContext();
  const keys = context.keys();

  assert.equal(Object.isFrozen(context), true);
  assert.equal(Object.isFrozen(keys), true);
  assert.throws(() => keys.push("identity.role.manage"), TypeError);
  assert.equal(Authorization.can(context, "identity.role.manage"), false);
});
