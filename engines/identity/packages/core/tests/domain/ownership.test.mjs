import assert from "node:assert/strict";
import test from "node:test";

import {
  CompanyId,
  CompanyMemberships,
  Membership,
  MembershipId,
  OwnershipError,
  RoleId,
  UserId,
} from "../../dist/index.js";

const OWNER = new RoleId("r-owner");
const ADMIN = new RoleId("r-admin");
const MEMBER = new RoleId("r-member");
const ACCOUNTANT = new RoleId("r-accountant");

function aMembership(id, roleIds = [], props = {}) {
  return new Membership({
    id: new MembershipId(id),
    companyId: new CompanyId("c-1"),
    userId: new UserId(`u-${id}`),
    roleIds,
    ...props,
  });
}

function aTeam(...memberships) {
  return new CompanyMemberships({ memberships, ownerRoleId: OWNER });
}

function ids(memberships) {
  return memberships.map((membership) => membership.id.value);
}

function roles(membership) {
  return membership.roleIds.map((roleId) => roleId.value);
}

function aRefusal(name, ...patterns) {
  return (error) => {
    assert.ok(error instanceof OwnershipError, `unexpected error ${error.name}`);
    assert.equal(error.name, name);
    for (const pattern of patterns) {
      assert.match(error.message, pattern);
    }
    return true;
  };
}

test("a team exposes its memberships, its owner role and its active owners", () => {
  const team = aTeam(
    aMembership("m-1", [OWNER]),
    aMembership("m-2", [OWNER], { status: "suspended" }),
    aMembership("m-3", [MEMBER]),
  );

  assert.deepEqual(ids(team.memberships), ["m-1", "m-2", "m-3"]);
  assert.deepEqual(ids(team.activeOwners), ["m-1"]);
  assert.ok(team.ownerRoleId.equals(OWNER));
  assert.equal(team.find(new MembershipId("m-2")).status, "suspended");
  assert.equal(team.find(new MembershipId("m-9")), undefined);
  assert.doesNotThrow(() => team.assertHasActiveOwner());
});

test("a company that ends with no active owner is refused by the invariant", () => {
  const suspendedOwnersOnly = aTeam(
    aMembership("m-1", [OWNER], { status: "suspended" }),
    aMembership("m-2", [MEMBER]),
  );

  assert.throws(() => suspendedOwnersOnly.assertHasActiveOwner(), aRefusal("NoActiveOwnerError"));
});

test("the last active owner cannot leave", () => {
  const team = aTeam(aMembership("m-1", [OWNER]), aMembership("m-2", [MEMBER]));

  assert.throws(
    () => team.leave(new MembershipId("m-1")),
    aRefusal("LastActiveOwnerCannotLeaveError", /owner/),
  );
});

test("a member who is not an owner can leave without breaking the invariant", () => {
  const team = aTeam(aMembership("m-1", [OWNER]), aMembership("m-2", [MEMBER]));
  const after = team.leave(new MembershipId("m-2"));

  assert.equal(after.find(new MembershipId("m-2")).status, "removed");
  assert.ok(!after.find(new MembershipId("m-2")).occupiesSeat);
  assert.equal(team.find(new MembershipId("m-2")).status, "active");
  assert.deepEqual(ids(after.activeOwners), ["m-1"]);
  assert.doesNotThrow(() => after.assertHasActiveOwner());
});

test("a suspended owner can leave: the active owner is not the one waving goodbye", () => {
  const team = aTeam(
    aMembership("m-1", [OWNER]),
    aMembership("m-2", [OWNER], { status: "suspended" }),
  );
  const after = team.leave(new MembershipId("m-2"));

  assert.equal(after.find(new MembershipId("m-2")).status, "removed");
  assert.deepEqual(ids(after.activeOwners), ["m-1"]);
});

test("an owner can leave when another active owner stays", () => {
  const team = aTeam(aMembership("m-1", [OWNER]), aMembership("m-2", [OWNER]));
  const after = team.leave(new MembershipId("m-1"));

  assert.deepEqual(ids(after.activeOwners), ["m-2"]);
  assert.doesNotThrow(() => after.assertHasActiveOwner());
});

test("the last active owner cannot be demoted, not even by itself", () => {
  const team = aTeam(aMembership("m-1", [OWNER]), aMembership("m-2", [MEMBER]));

  assert.throws(
    () => team.demote(new MembershipId("m-1"), new MembershipId("m-1")),
    aRefusal("LastActiveOwnerCannotBeDemotedError", /owner/),
  );
});

test("an owner can demote another owner and keeps its other roles", () => {
  const team = aTeam(aMembership("m-1", [OWNER]), aMembership("m-2", [OWNER, ACCOUNTANT]));
  const after = team.demote(new MembershipId("m-2"), new MembershipId("m-1"));

  assert.deepEqual(roles(after.find(new MembershipId("m-2"))), ["r-accountant"]);
  assert.deepEqual(ids(after.activeOwners), ["m-1"]);
  assert.deepEqual(roles(team.find(new MembershipId("m-2"))), ["r-owner", "r-accountant"]);
  assert.doesNotThrow(() => after.assertHasActiveOwner());
});

test("demoting somebody who is not an owner is refused", () => {
  const team = aTeam(aMembership("m-1", [OWNER]), aMembership("m-2", [ADMIN]));

  assert.throws(
    () => team.demote(new MembershipId("m-2"), new MembershipId("m-1")),
    aRefusal("NotAnOwnerError"),
  );
});

test("an admin can neither remove nor demote an owner", () => {
  const team = aTeam(
    aMembership("m-1", [OWNER]),
    aMembership("m-2", [ADMIN]),
    aMembership("m-3", [OWNER]),
  );

  assert.throws(
    () => team.remove(new MembershipId("m-1"), new MembershipId("m-2")),
    aRefusal("AdminCannotChangeOwnerError", /admin/, /owner/),
  );
  assert.throws(
    () => team.demote(new MembershipId("m-3"), new MembershipId("m-2")),
    aRefusal("AdminCannotChangeOwnerError", /admin/, /owner/),
  );
});

test("an admin can remove a member who is not an owner", () => {
  const team = aTeam(
    aMembership("m-1", [OWNER]),
    aMembership("m-2", [ADMIN]),
    aMembership("m-4", [MEMBER]),
  );
  const after = team.remove(new MembershipId("m-4"), new MembershipId("m-2"));

  assert.equal(after.find(new MembershipId("m-4")).status, "removed");
  assert.deepEqual(ids(after.activeOwners), ["m-1"]);
});

test("an owner can remove another owner when one active owner stays", () => {
  const team = aTeam(aMembership("m-1", [OWNER]), aMembership("m-2", [OWNER]));
  const after = team.remove(new MembershipId("m-2"), new MembershipId("m-1"));

  assert.equal(after.find(new MembershipId("m-2")).status, "removed");
  assert.deepEqual(ids(after.activeOwners), ["m-1"]);
  assert.doesNotThrow(() => after.assertHasActiveOwner());
});

test("the last active owner cannot be removed", () => {
  const team = aTeam(aMembership("m-1", [OWNER]), aMembership("m-2", [ADMIN]));

  assert.throws(
    () => team.remove(new MembershipId("m-1"), new MembershipId("m-1")),
    aRefusal("LastActiveOwnerCannotBeRemovedError", /owner/),
  );
});

test("ownership is transferred by an explicit operation", () => {
  const team = aTeam(aMembership("m-1", [OWNER]), aMembership("m-2", [MEMBER]));
  const after = team.transferOwnership(new MembershipId("m-2"), new MembershipId("m-1"));

  assert.deepEqual(roles(after.find(new MembershipId("m-2"))), ["r-member", "r-owner"]);
  assert.deepEqual(roles(after.find(new MembershipId("m-1"))), []);
  assert.deepEqual(ids(after.activeOwners), ["m-2"]);
  assert.doesNotThrow(() => after.assertHasActiveOwner());

  assert.deepEqual(ids(team.activeOwners), ["m-1"]);
  assert.deepEqual(roles(team.find(new MembershipId("m-2"))), ["r-member"]);
});

test("a transfer to a suspended member would leave the company without an active owner", () => {
  const team = aTeam(
    aMembership("m-1", [OWNER]),
    aMembership("m-2", [MEMBER], { status: "suspended" }),
  );

  assert.throws(
    () => team.transferOwnership(new MembershipId("m-2"), new MembershipId("m-1")),
    aRefusal("OwnershipTransferTargetNotActiveError", /active/),
  );
});

test("only an active owner can transfer ownership", () => {
  const withAdmin = aTeam(
    aMembership("m-1", [OWNER]),
    aMembership("m-2", [ADMIN]),
    aMembership("m-3", [MEMBER]),
  );

  assert.throws(
    () => withAdmin.transferOwnership(new MembershipId("m-3"), new MembershipId("m-2")),
    aRefusal("OwnershipTransferRequiresOwnerError", /owner/),
  );

  const withSuspendedOwner = aTeam(
    aMembership("m-1", [OWNER], { status: "suspended" }),
    aMembership("m-2", [MEMBER]),
  );

  assert.throws(
    () => withSuspendedOwner.transferOwnership(new MembershipId("m-2"), new MembershipId("m-1")),
    aRefusal("OwnershipTransferRequiresOwnerError", /owner/),
  );
});

test("transferring ownership to somebody who already owns is refused", () => {
  const team = aTeam(aMembership("m-1", [OWNER]), aMembership("m-2", [OWNER]));

  assert.throws(
    () => team.transferOwnership(new MembershipId("m-2"), new MembershipId("m-1")),
    aRefusal("OwnershipTransferTargetAlreadyOwnerError", /owner/),
  );
});

test("an unknown membership is refused instead of invented", () => {
  const team = aTeam(aMembership("m-1", [OWNER]));
  const unknown = new MembershipId("m-9");

  for (const operation of [
    () => team.leave(unknown),
    () => team.remove(unknown, new MembershipId("m-1")),
    () => team.remove(new MembershipId("m-1"), unknown),
    () => team.demote(unknown, new MembershipId("m-1")),
    () => team.transferOwnership(unknown, new MembershipId("m-1")),
  ]) {
    assert.throws(operation, aRefusal("UnknownMembershipError", /m-9/));
  }
});

test("a team holds the memberships of one company only", () => {
  const foreigner = new Membership({
    id: new MembershipId("m-9"),
    companyId: new CompanyId("c-2"),
    userId: new UserId("u-9"),
  });

  assert.throws(
    () => aTeam(aMembership("m-1", [OWNER]), foreigner),
    aRefusal("MixedCompanyMembershipsError"),
  );
});

test("a duplicated membership is refused instead of counted twice", () => {
  assert.throws(
    () => aTeam(aMembership("m-1", [OWNER]), aMembership("m-1", [MEMBER])),
    aRefusal("DuplicateMembershipError", /m-1/),
  );
});

test("a malformed team is refused instead of silently collected", () => {
  for (const memberships of [null, "m-1", {}, 42]) {
    assert.throws(
      () => new CompanyMemberships({ memberships, ownerRoleId: OWNER }),
      aRefusal("InvalidMembershipsError"),
    );
  }

  assert.throws(
    () => new CompanyMemberships({ memberships: ["m-1"], ownerRoleId: OWNER }),
    aRefusal("InvalidMembershipError"),
  );

  for (const ownerRoleId of [null, "r-owner", undefined]) {
    assert.throws(
      () => new CompanyMemberships({ memberships: [aMembership("m-1", [OWNER])], ownerRoleId }),
      aRefusal("InvalidOwnerRoleIdError"),
    );
  }
});

test("a team and its membership list are frozen", () => {
  const team = aTeam(aMembership("m-1", [OWNER]));

  assert.throws(() => {
    team.ownerRoleId = ADMIN;
  }, TypeError);
  assert.throws(() => {
    team.memberships.push(aMembership("m-2", [MEMBER]));
  }, TypeError);
});

test("a suspended owner cannot remove another owner", () => {
  const target = aMembership("m-a", [OWNER]);
  const actor = aMembership("m-b", [OWNER], { status: "suspended" });
  const team = aTeam(target, actor);

  // remove(target, actor): primero a quien se le da de baja, despues quien la ejecuta. La guarda
  // del actor activo corre antes de mirar al objetivo (L7), asi que el error es el uniforme.
  assert.throws(() => team.remove(target.id, actor.id), aRefusal("InactiveActorError"));
});

test("a suspended or removed actor cannot remove an active member", () => {
  for (const status of ["suspended", "removed"]) {
    const target = aMembership("m-victim", [MEMBER]);
    const actor = aMembership("m-actor", [MEMBER], { status });
    const team = aTeam(aMembership("m-1", [OWNER]), target, actor);

    assert.throws(() => team.remove(target.id, actor.id), aRefusal("InactiveActorError"));
  }
});

test("a suspended owner cannot demote another owner", () => {
  const target = aMembership("m-a", [OWNER]);
  const actor = aMembership("m-b", [OWNER], { status: "suspended" });
  const team = aTeam(target, actor);

  // demote(target, actor): mismo orden que remove.
  assert.throws(
    () => team.demote(target.id, actor.id),
    aRefusal("InactiveActorCannotChangeOwnerError"),
  );
});

test("a suspended member who is not an owner is still refused as an admin", () => {
  const target = aMembership("m-a", [OWNER]);
  const actor = aMembership("m-b", [ADMIN], { status: "suspended" });
  const team = aTeam(target, actor);

  // No ser owner pesa mas que no estar activo: la negativa es la del admin, no la del owner inactivo.
  assert.throws(() => team.remove(target.id, actor.id), aRefusal("AdminCannotChangeOwnerError"));
  assert.throws(() => team.demote(target.id, actor.id), aRefusal("AdminCannotChangeOwnerError"));
});

test("two memberships for the same user in one company are refused", () => {
  const first = aMembership("m-a", [MEMBER], { userId: new UserId("u-same") });
  const second = aMembership("m-b", [MEMBER], { userId: new UserId("u-same") });

  assert.throws(() => aTeam(first, second), aRefusal("DuplicateMembershipForUserError"));
});
