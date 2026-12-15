import assert from "node:assert/strict";
import test from "node:test";

import { createAuditWriter } from "./audit-fakes.mjs";
import { assertNoForbiddenFields } from "./event-assertions.mjs";
import {
  ADMIN_ROLE,
  ADMIN_USER,
  aWorld,
  COMPANY,
  OWNER_USER,
  READER_ROLE,
  WIDE_ROLE,
} from "./role-world.mjs";

function assertClean(entries) {
  for (const entry of entries) {
    assertNoForbiddenFields(entry);
  }
}

test("role and permission use cases audit accepted operations with actor and correlation", async () => {
  const audit = createAuditWriter();
  const world = aWorld({ audit });

  const created = await world.create({ correlationId: "corr-create-role" });
  const createdEntry = audit.of("role.created", "accepted");
  assert.equal(createdEntry.length, 1);
  assert.equal(createdEntry[0].actorUserId, OWNER_USER);
  assert.equal(createdEntry[0].companyId, COMPANY);
  assert.equal(createdEntry[0].resourceId, created.role.id.value);
  assert.equal(createdEntry[0].correlationId, "corr-create-role");

  await world.update({ correlationId: "corr-update-role" });
  const updated = audit.of("role.permissions_changed", "accepted");
  assert.equal(updated.length, 1);
  assert.equal(updated[0].resourceId, ADMIN_ROLE);
  assert.equal(updated[0].correlationId, "corr-update-role");
  assert.ok(Array.isArray(updated[0].changes));

  await world.assign({ correlationId: "corr-assign" });
  const assigned = audit.of("role.assigned", "accepted");
  assert.equal(assigned.length, 1);
  assert.equal(assigned[0].resourceId, "m-2");
  assert.deepEqual(assigned[0].changes, [{ field: "roleId", to: READER_ROLE }]);

  await world.revoke({ correlationId: "corr-revoke" });
  const revoked = audit.of("role.revoked", "accepted");
  assert.equal(revoked.length, 1);
  assert.equal(revoked[0].resourceId, "m-2");
  assert.deepEqual(revoked[0].changes, [{ field: "roleId", from: ADMIN_ROLE }]);

  const deletion = aWorld({ audit });
  await deletion.remove({ correlationId: "corr-delete-role" });
  assert.equal(audit.of("role.deleted", "accepted")[0].resourceId, READER_ROLE);

  await world.disable({ correlationId: "corr-disable" });
  const disabled = audit.of("permission.disabled", "accepted");
  assert.equal(disabled.length, 1);
  assert.equal(disabled[0].resourceType, "permission");
  assert.equal(disabled[0].resourceId, "inventory.stock.transfer");
  assert.equal(disabled[0].actorUserId, OWNER_USER);

  await world.enable({ correlationId: "corr-enable" });
  const enabled = audit.of("permission.enabled", "accepted");
  assert.equal(enabled.length, 1);
  assert.equal(enabled[0].resourceId, "inventory.stock.transfer");
  assert.equal(enabled[0].correlationId, "corr-enable");
  assertClean(audit.entries);
});

test("denied role and permission attempts are audited as rejected with the actor", async () => {
  const audit = createAuditWriter();
  const world = aWorld({ audit });

  await assert.rejects(
    world.create({
      actorUserId: ADMIN_USER,
      permissionKeys: ["inventory.stock.read", "contability.entry.write"],
      correlationId: "corr-create-denied",
    }),
    (error) => error.name === "RoleEscalationDeniedError",
  );
  await assert.rejects(
    world.update({
      actorUserId: ADMIN_USER,
      roleId: WIDE_ROLE,
      permissionKeys: ["inventory.stock.read"],
      correlationId: "corr-update-denied",
    }),
    (error) => error.name === "RoleEscalationDeniedError",
  );
  await assert.rejects(
    world.remove({
      actorUserId: ADMIN_USER,
      roleId: WIDE_ROLE,
      correlationId: "corr-delete-denied",
    }),
    (error) => error.name === "RoleEscalationDeniedError",
  );
  await assert.rejects(
    world.assign({
      actorUserId: ADMIN_USER,
      roleId: WIDE_ROLE,
      correlationId: "corr-assign-denied",
    }),
    (error) => error.name === "RoleEscalationDeniedError",
  );
  await assert.rejects(
    world.revoke({
      actorUserId: ADMIN_USER,
      roleId: WIDE_ROLE,
      correlationId: "corr-revoke-denied",
    }),
    (error) => error.name === "RoleEscalationDeniedError",
  );
  await assert.rejects(
    world.disable({
      actorUserId: ADMIN_USER,
      permissionKey: "contability.entry.write",
      correlationId: "corr-disable-denied",
    }),
    (error) => error.name === "PermissionEscalationDeniedError",
  );
  await assert.rejects(
    world.enable({
      actorUserId: ADMIN_USER,
      permissionKey: "contability.entry.write",
      correlationId: "corr-enable-denied",
    }),
    (error) => error.name === "PermissionEscalationDeniedError",
  );

  for (const action of [
    "role.created",
    "role.permissions_changed",
    "role.deleted",
    "role.assigned",
    "role.revoked",
  ]) {
    const denied = audit.of(action, "rejected");
    assert.equal(denied.length, 1, `${action} debe quedar auditada como rechazada`);
    assert.equal(denied[0].actorUserId, ADMIN_USER);
    assert.equal(denied[0].companyId, COMPANY);
    assert.equal(denied[0].result, "rejected");
  }

  for (const [action, correlation] of [
    ["permission.disabled", "corr-disable-denied"],
    ["permission.enabled", "corr-enable-denied"],
  ]) {
    const denied = audit.of(action, "rejected");
    assert.equal(denied.length, 1);
    assert.equal(denied[0].actorUserId, ADMIN_USER);
    assert.equal(denied[0].correlationId, correlation);
  }
  assertClean(audit.entries);
});

test("a missing actor context is audited as rejected even when the actor is not resolved", async () => {
  const audit = createAuditWriter();
  const world = aWorld({ audit });

  await assert.rejects(
    world.create({ actor: null, correlationId: "corr-no-actor" }),
    (error) => error.name === "ActorContextRequiredError",
  );

  const denied = audit.of("role.created", "rejected");
  assert.equal(denied.length, 1);
  assert.equal(denied[0].actorUserId, undefined);
  assert.equal(denied[0].companyId, COMPANY);
  assert.equal(denied[0].correlationId, "corr-no-actor");
});
