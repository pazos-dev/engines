import assert from "node:assert/strict";
import test from "node:test";

import { createAuditWriter } from "./audit-fakes.mjs";
import { assertNoForbiddenFields } from "./event-assertions.mjs";
import { createInvitationWorld, INVITED, INVITED_TOKEN, OWNER_USER } from "./invitation-world.mjs";

function assertClean(entries, values = []) {
  for (const entry of entries) {
    assertNoForbiddenFields(entry);
    const serialized = JSON.stringify(entry);

    for (const value of values) {
      assert.ok(!serialized.includes(value), `audit leaks a sensitive value: ${serialized}`);
    }
  }
}

test("inviteMember audits the accepted invitation without email or token", async () => {
  const audit = createAuditWriter();
  const world = createInvitationWorld({ audit, maxUsers: 5 });

  const result = await world.invite({
    email: INVITED,
    roleIds: ["r-member", "r-accountant"],
    correlationId: "corr-invite",
  });

  const invited = audit.of("member.invited", "accepted");
  assert.equal(invited.length, 1);
  assert.equal(invited[0].actorUserId, OWNER_USER);
  assert.equal(invited[0].companyId, "company-1");
  assert.equal(invited[0].resourceType, "invitation");
  assert.equal(invited[0].resourceId, result.invitation.id);
  assert.equal(invited[0].correlationId, "corr-invite");
  assertClean(audit.entries, [INVITED, result.token, await world.tokens.hash(result.token)]);
});

test("inviteMember audits the denied escalation", async () => {
  const audit = createAuditWriter();
  const world = createInvitationWorld({
    audit,
    maxUsers: 5,
    roles: [
      { id: "r-owner", permissionKeys: ["inventory.stock.read"] },
      { id: "r-member", permissionKeys: ["contability.entry.write"] },
    ],
  });

  await assert.rejects(
    world.invite({ correlationId: "corr-invite-denied" }),
    (error) => error.name === "RoleEscalationDeniedError",
  );

  const denied = audit.of("member.invited", "rejected");
  assert.equal(denied.length, 1);
  assert.equal(denied[0].actorUserId, OWNER_USER);
  assert.equal(denied[0].companyId, "company-1");
  assert.equal(denied[0].correlationId, "corr-invite-denied");
  assertClean(audit.entries, [INVITED]);
});

test("resendInvitation, revokeInvitation and acceptInvitation are audited without secrets", async () => {
  const audit = createAuditWriter();
  const world = createInvitationWorld({ audit, maxUsers: 5 });
  await world.seedInvitation({ id: "invitation-old", roleIds: ["r-member"] });

  const resent = await world.resend({
    invitationId: "invitation-old",
    correlationId: "corr-resend",
  });
  const resentEntry = audit.of("invitation.resent", "accepted");
  assert.equal(resentEntry.length, 1);
  assert.equal(resentEntry[0].companyId, "company-1");
  assert.equal(resentEntry[0].resourceId, resent.invitation.id);
  assert.equal(resentEntry[0].correlationId, "corr-resend");
  assertClean(audit.entries, [INVITED, resent.token, await world.tokens.hash(resent.token)]);

  await world.revoke({ invitationId: resent.invitation.id, correlationId: "corr-revoke" });
  const revoked = audit.of("invitation.revoked", "accepted");
  assert.equal(revoked.length, 1);
  assert.equal(revoked[0].resourceId, resent.invitation.id);
  assert.equal(revoked[0].correlationId, "corr-revoke");

  const accepting = createInvitationWorld({ audit });
  await accepting.seedInvitation({ roleIds: ["r-member"] });
  const accepted = await accepting.accept({ correlationId: "corr-accept" });
  const acceptedEntry = audit.of("invitation.accepted", "accepted");
  assert.equal(acceptedEntry.length, 1);
  assert.equal(acceptedEntry[0].companyId, "company-1");
  assert.equal(acceptedEntry[0].resourceId, accepted.invitation.id);
  assert.equal(acceptedEntry[0].actorUserId, accepted.user.id.value);
  assert.equal(acceptedEntry[0].correlationId, "corr-accept");
  assertClean(audit.entries, [
    INVITED,
    INVITED_TOKEN,
    accepted.emailVerificationToken ?? "",
    await accepting.tokens.hash(INVITED_TOKEN),
  ]);
});
