import assert from "node:assert/strict";
import test from "node:test";

import {
  CompanyId,
  Membership,
  MembershipError,
  MembershipId,
  RoleId,
  UserId,
} from "../../dist/index.js";

function aMembership(props = {}) {
  return new Membership({
    id: new MembershipId("m-1"),
    companyId: new CompanyId("c-1"),
    userId: new UserId("u-1"),
    ...props,
  });
}

function roleIds(membership) {
  return membership.roleIds.map((roleId) => roleId.value);
}

test("a membership is born active, inside its company, and with no roles", () => {
  const membership = aMembership();

  assert.equal(membership.status, "active");
  assert.ok(membership.isActive);
  assert.ok(!membership.isSuspended);
  assert.ok(!membership.isRemoved);
  assert.equal(membership.id.value, "m-1");
  assert.equal(membership.companyId.value, "c-1");
  assert.equal(membership.userId.value, "u-1");
  assert.deepEqual(roleIds(membership), []);
});

test("a membership can be rehydrated in any of its three states", () => {
  assert.ok(aMembership({ status: "suspended" }).isSuspended);
  assert.ok(aMembership({ status: "removed" }).isRemoved);
});

test("only an absent status takes the default: a present but invalid one, null included, is rejected", () => {
  const absent = new Membership({
    id: new MembershipId("m-1"),
    companyId: new CompanyId("c-1"),
    userId: new UserId("u-1"),
  });

  assert.equal(absent.status, "active");

  for (const status of ["zombie", "", null, 7]) {
    assert.throws(
      () => aMembership({ status }),
      (error) => {
        assert.ok(error instanceof MembershipError);
        assert.equal(error.name, "UnknownMembershipStatusError");
        return true;
      },
    );
  }
});

test("suspending and reactivating returns a new membership and leaves the original alone", () => {
  const active = aMembership({ roleIds: [new RoleId("r-member")] });
  const suspended = active.suspend();

  assert.equal(suspended.status, "suspended");
  assert.equal(active.status, "active");
  assert.notEqual(suspended, active);
  assert.ok(suspended.id.equals(active.id));
  assert.ok(suspended.companyId.equals(active.companyId));
  assert.ok(suspended.userId.equals(active.userId));
  assert.deepEqual(roleIds(suspended), ["r-member"]);
  assert.equal(suspended.reactivate().status, "active");
});

test("removing a membership is terminal", () => {
  const removed = aMembership().remove();

  assert.ok(removed.isRemoved);
  assert.equal(aMembership({ status: "suspended" }).remove().status, "removed");

  for (const transition of [
    () => removed.suspend(),
    () => removed.reactivate(),
    () => removed.remove(),
  ]) {
    assert.throws(transition, (error) => {
      assert.ok(error instanceof MembershipError);
      assert.equal(error.name, "MembershipTransitionError");
      assert.match(error.message, /removed/);
      return true;
    });
  }
});

test("a suspended membership still occupies a seat; only the removal frees it", () => {
  assert.ok(aMembership().occupiesSeat);
  assert.ok(aMembership({ status: "suspended" }).occupiesSeat);
  assert.ok(aMembership().suspend().occupiesSeat);
  assert.ok(!aMembership({ status: "removed" }).occupiesSeat);
  assert.ok(!aMembership().remove().occupiesSeat);
});

test("a membership holds several roles, deduplicated, and answers whether it has one", () => {
  const membership = aMembership({
    roleIds: [new RoleId("r-member"), new RoleId("r-accountant"), new RoleId("r-member")],
  });

  assert.deepEqual(roleIds(membership), ["r-member", "r-accountant"]);
  assert.ok(membership.hasRole(new RoleId("r-accountant")));
  assert.ok(!membership.hasRole(new RoleId("r-owner")));
});

test("assigning and revoking a role returns a new membership and leaves the original alone", () => {
  const membership = aMembership({ roleIds: [new RoleId("r-member")] });

  const withOwner = membership.assignRole(new RoleId("r-owner"));
  assert.deepEqual(roleIds(withOwner), ["r-member", "r-owner"]);
  assert.deepEqual(roleIds(membership), ["r-member"]);
  assert.deepEqual(roleIds(withOwner.assignRole(new RoleId("r-owner"))), ["r-member", "r-owner"]);

  assert.deepEqual(roleIds(withOwner.revokeRole(new RoleId("r-member"))), ["r-owner"]);
  assert.deepEqual(roleIds(withOwner.revokeRole(new RoleId("r-absent"))), ["r-member", "r-owner"]);
});

test("a membership and its role list are frozen", () => {
  const membership = aMembership({ roleIds: [new RoleId("r-member")] });

  assert.throws(() => {
    membership.status = "removed";
  }, TypeError);
  assert.throws(() => {
    membership.roleIds.push(new RoleId("r-owner"));
  }, TypeError);
});

test("only an absent role list takes the default: a present but invalid one is rejected", () => {
  const absent = new Membership({
    id: new MembershipId("m-1"),
    companyId: new CompanyId("c-1"),
    userId: new UserId("u-1"),
  });

  assert.deepEqual(roleIds(absent), []);

  for (const roleIdsValue of [null, "r-owner", {}, 42]) {
    assert.throws(
      () => aMembership({ roleIds: roleIdsValue }),
      (error) => {
        assert.ok(error instanceof MembershipError);
        assert.equal(error.name, "InvalidMembershipRoleIdsError");
        return true;
      },
    );
  }

  for (const roleId of ["r-owner", null, 7]) {
    assert.throws(
      () => aMembership({ roleIds: [roleId] }),
      (error) => {
        assert.ok(error instanceof MembershipError);
        assert.equal(error.name, "InvalidMembershipRoleIdError");
        return true;
      },
    );
  }
});

test("assigning or revoking something that is not a role id is rejected", () => {
  for (const roleId of ["r-owner", null]) {
    assert.throws(
      () => aMembership().assignRole(roleId),
      (error) => {
        assert.equal(error.name, "InvalidMembershipRoleIdError");
        return true;
      },
    );
    assert.throws(
      () => aMembership().revokeRole(roleId),
      (error) => {
        assert.equal(error.name, "InvalidMembershipRoleIdError");
        return true;
      },
    );
  }
});
