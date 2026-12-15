import assert from "node:assert/strict";
import test from "node:test";

import { CompanyId, Role, RoleError, RoleId } from "../../dist/index.js";

function aRole(props = {}) {
  return new Role({
    id: new RoleId("r-1"),
    companyId: new CompanyId("c-1"),
    name: "Accountant",
    ...props,
  });
}

test("a role is born inside its company, not system, and without permissions", () => {
  const role = aRole({ name: "  Accountant  " });

  assert.equal(role.name, "Accountant");
  assert.equal(role.id.value, "r-1");
  assert.equal(role.companyId.value, "c-1");
  assert.ok(!role.isSystem);
  assert.deepEqual(role.permissionKeys, []);
  assert.ok(!role.hasPermission("identity.role.manage"));
});

test("a role keeps its permission keys trimmed and deduplicated", () => {
  const role = aRole({
    permissionKeys: [" inventory.stock.read ", "inventory.stock.transfer", "inventory.stock.read"],
  });

  assert.deepEqual(role.permissionKeys, ["inventory.stock.read", "inventory.stock.transfer"]);
  assert.ok(role.hasPermission("inventory.stock.transfer"));
  assert.ok(!role.hasPermission("inventory.stock.write"));
});

test("a system role carries the flag of the seed", () => {
  for (const name of ["owner", "admin", "member", "accountant"]) {
    assert.ok(aRole({ name, isSystem: true }).isSystem);
  }
});

test("a role name has to say something", () => {
  for (const name of ["", "   ", "a".repeat(64), null, 7]) {
    assert.throws(
      () => aRole({ name }),
      (error) => {
        assert.ok(error instanceof RoleError);
        assert.ok(
          ["InvalidRoleNameError", "RoleNameTooLongError"].includes(error.name),
          `unexpected error name ${error.name}`,
        );
        return true;
      },
    );
  }
});

test("only an absent flag takes the default: a present but invalid one, null included, is rejected", () => {
  const absent = new Role({
    id: new RoleId("r-1"),
    companyId: new CompanyId("c-1"),
    name: "Custom",
  });

  assert.equal(absent.isSystem, false);
  assert.deepEqual(absent.permissionKeys, []);

  for (const isSystem of [null, "true", 0]) {
    assert.throws(
      () => aRole({ isSystem }),
      (error) => {
        assert.ok(error instanceof RoleError);
        assert.equal(error.name, "InvalidRoleSystemFlagError");
        return true;
      },
    );
  }
});

test("only an absent permission list takes the default: a present but invalid one is rejected", () => {
  for (const permissionKeys of [null, "inventory.stock.read", {}, 42]) {
    assert.throws(
      () => aRole({ permissionKeys }),
      (error) => {
        assert.ok(error instanceof RoleError);
        assert.equal(error.name, "InvalidRolePermissionKeysError");
        return true;
      },
    );
  }

  for (const key of ["", "   ", null, 7]) {
    assert.throws(
      () => aRole({ permissionKeys: [key] }),
      (error) => {
        assert.ok(error instanceof RoleError);
        assert.equal(error.name, "InvalidRolePermissionKeyError");
        return true;
      },
    );
  }
});

test("changing the permissions returns a new role and leaves the original alone", () => {
  const role = aRole({ permissionKeys: ["inventory.stock.read"] });
  const changed = role.withPermissions(["inventory.stock.read", "inventory.stock.transfer"]);

  assert.deepEqual(changed.permissionKeys, ["inventory.stock.read", "inventory.stock.transfer"]);
  assert.deepEqual(role.permissionKeys, ["inventory.stock.read"]);
  assert.notEqual(changed, role);
  assert.ok(changed.id.equals(role.id));
  assert.deepEqual(changed.withPermissions([]).permissionKeys, []);
});

test("a system role survives a permission change as a system role", () => {
  const role = aRole({ name: "owner", isSystem: true, permissionKeys: ["a"] });

  assert.ok(role.withPermissions(["b"]).isSystem);
  assert.equal(role.withPermissions(["b"]).name, "owner");
});

test("a role and its permission list are frozen", () => {
  const role = aRole({ permissionKeys: ["inventory.stock.read"] });

  assert.throws(() => {
    role.name = "Other";
  }, TypeError);
  assert.throws(() => {
    role.permissionKeys.push("inventory.stock.write");
  }, TypeError);
});

test("a system role cannot be deleted", () => {
  const owner = aRole({ name: "owner", isSystem: true });

  assert.throws(
    () => owner.assertCanBeDeleted(0),
    (error) => {
      assert.ok(error instanceof RoleError);
      assert.equal(error.name, "SystemRoleNotDeletableError");
      assert.match(error.message, /owner/);
      return true;
    },
  );
});

test("a role with members is not deleted, and the refusal says how many", () => {
  assert.throws(
    () => aRole().assertCanBeDeleted(3),
    (error) => {
      assert.ok(error instanceof RoleError);
      assert.equal(error.name, "RoleInUseError");
      assert.match(error.message, /\b3\b/);
      return true;
    },
  );
});

test("a system role with members is refused as a system role, not as a role in use", () => {
  const owner = aRole({ name: "owner", isSystem: true });

  assert.throws(
    () => owner.assertCanBeDeleted(3),
    (error) => {
      assert.ok(error instanceof RoleError);
      assert.equal(error.name, "SystemRoleNotDeletableError");
      return true;
    },
  );
});

test("a role nobody uses can be deleted", () => {
  assert.doesNotThrow(() => aRole().assertCanBeDeleted(0));
});

test("a member count that is not a count is rejected instead of reported", () => {
  for (const memberCount of [-1, 1.5, Number.NaN, null, "3"]) {
    assert.throws(
      () => aRole().assertCanBeDeleted(memberCount),
      (error) => {
        assert.ok(error instanceof RoleError);
        assert.equal(error.name, "InvalidRoleMemberCountError");
        return true;
      },
    );
  }
});
