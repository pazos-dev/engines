import assert from "node:assert/strict";
import test from "node:test";

import {
  CompanyId,
  Membership,
  MembershipId,
  Role,
  RoleId,
  UserId,
  resolveEffectivePermissions,
} from "../../dist/index.js";

const OWNER = new RoleId("r-owner");
const MEMBER = new RoleId("r-member");
const ACCOUNTANT = new RoleId("r-accountant");

function aMembership(roleIds = []) {
  return new Membership({
    id: new MembershipId("m-1"),
    companyId: new CompanyId("c-1"),
    userId: new UserId("u-1"),
    roleIds,
  });
}

function aRole(id, permissionKeys) {
  return new Role({
    id: new RoleId(id),
    companyId: new CompanyId("c-1"),
    name: id,
    permissionKeys,
  });
}

const ROLES = [
  aRole("r-member", ["inventory.stock.read", "inventory.stock.transfer"]),
  aRole("r-accountant", ["inventory.stock.read", "contability.entry.write"]),
  aRole("r-owner", ["identity.role.manage"]),
];

test("effective permissions are the union of the permission keys of the assigned roles", () => {
  const permissions = resolveEffectivePermissions(aMembership([MEMBER, ACCOUNTANT]), ROLES);

  assert.ok(permissions instanceof Set);
  assert.deepEqual([...permissions].toSorted(), [
    "contability.entry.write",
    "inventory.stock.read",
    "inventory.stock.transfer",
  ]);
});

test("a membership without roles holds no permissions", () => {
  assert.equal(resolveEffectivePermissions(aMembership(), ROLES).size, 0);
});

test("a role the membership does not hold contributes nothing", () => {
  const permissions = resolveEffectivePermissions(aMembership([MEMBER]), ROLES);

  assert.ok(!permissions.has("identity.role.manage"));
  assert.ok(!permissions.has("contability.entry.write"));
});

test("the union is computed once per call and hands back a fresh set", () => {
  const membership = aMembership([MEMBER]);
  const first = resolveEffectivePermissions(membership, ROLES);

  first.add("injected.permission");
  first.delete("inventory.stock.read");

  const second = resolveEffectivePermissions(membership, ROLES);

  assert.ok(!second.has("injected.permission"));
  assert.ok(second.has("inventory.stock.read"));
  assert.notEqual(first, second);
});

test("a membership that holds an unknown role id gets only what its known roles grant", () => {
  const permissions = resolveEffectivePermissions(
    aMembership([MEMBER, new RoleId("r-deleted")]),
    ROLES,
  );

  assert.deepEqual([...permissions].toSorted(), [
    "inventory.stock.read",
    "inventory.stock.transfer",
  ]);
});

test("the owner role contributes its keys like any other role", () => {
  const permissions = resolveEffectivePermissions(aMembership([OWNER]), ROLES);

  assert.deepEqual([...permissions], ["identity.role.manage"]);
});

test("a role from another company grants nothing even with the same role id", () => {
  const holder = aMembership([OWNER]);
  const foreign = new Role({
    id: OWNER,
    companyId: new CompanyId("c-2"),
    name: "r-owner",
    permissionKeys: ["identity.role.manage"],
  });

  assert.deepEqual([...resolveEffectivePermissions(holder, [foreign])], []);
});
