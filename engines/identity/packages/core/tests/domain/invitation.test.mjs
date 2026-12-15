import assert from "node:assert/strict";
import test from "node:test";

import {
  CompanyId,
  Email,
  Invitation,
  InvitationError,
  InvitationId,
  InvitationIdError,
  RoleId,
  UserId,
} from "../../dist/index.js";

const EXPIRES_AT = new Date("2027-03-01T12:00:00.000Z");
const BEFORE = new Date(EXPIRES_AT.getTime() - 1);
const AT = new Date(EXPIRES_AT.getTime());
const AFTER = new Date(EXPIRES_AT.getTime() + 1);
const HASH = "a".repeat(64);

function anInvitation(props = {}) {
  return new Invitation({
    id: new InvitationId("inv-1"),
    companyId: new CompanyId("c-1"),
    email: new Email("ana@example.com"),
    roleIds: [new RoleId("r-member")],
    expiresAt: EXPIRES_AT,
    tokenHash: HASH,
    ...props,
  });
}

function roleIds(invitation) {
  return invitation.roleIds.map((roleId) => roleId.value);
}

function assertInvitationError(error, name, pattern) {
  assert.ok(error instanceof InvitationError, `${error} is not an InvitationError`);
  assert.equal(error.name, name);
  if (pattern) {
    assert.match(error.message, pattern);
  }
  return true;
}

test("an invitation id is opaque, trimmed, compared by value and frozen", () => {
  const id = new InvitationId("  inv-1  ");

  assert.equal(id.value, "inv-1");
  assert.ok(id.equals(new InvitationId("inv-1")));
  assert.ok(!id.equals(new InvitationId("inv-2")));
  assert.equal(String(id), "inv-1");
  assert.throws(() => {
    id.value = "inv-2";
  }, TypeError);

  for (const value of ["", "   ", null, undefined, 7]) {
    assert.throws(
      () => new InvitationId(value),
      (error) => {
        assert.ok(error instanceof InvitationIdError);
        assert.equal(error.name, "InvalidInvitationIdError");
        return true;
      },
    );
  }
});

test("an invitation is born pending, inside its company, with an email, roles and a hash", () => {
  const email = new Email("Ana@Example.COM");
  const invitation = anInvitation({ email });

  assert.equal(invitation.status, "pending");
  assert.equal(invitation.id.value, "inv-1");
  assert.equal(invitation.companyId.value, "c-1");
  assert.equal(invitation.email, email);
  assert.equal(invitation.email.value, "ana@example.com");
  assert.deepEqual(roleIds(invitation), ["r-member"]);
  assert.equal(invitation.tokenHash, HASH);
  assert.equal(invitation.expiresAt.getTime(), EXPIRES_AT.getTime());
  assert.ok(!invitation.isExpiredAt(BEFORE));
});

test("only an absent status takes the pending default: a present but invalid one, null included, is rejected", () => {
  const absent = new Invitation({
    id: new InvitationId("inv-1"),
    companyId: new CompanyId("c-1"),
    email: new Email("ana@example.com"),
    expiresAt: EXPIRES_AT,
    tokenHash: HASH,
  });

  assert.equal(absent.status, "pending");

  for (const status of ["zombie", "", null, 7]) {
    assert.throws(
      () => anInvitation({ status }),
      (error) => assertInvitationError(error, "UnknownInvitationStatusError", /zombie|status/),
    );
  }
});

test("an invitation can be rehydrated in any of its four states", () => {
  assert.equal(anInvitation({ status: "pending" }).status, "pending");
  assert.equal(anInvitation({ status: "accepted" }).status, "accepted");
  assert.equal(anInvitation({ status: "revoked" }).status, "revoked");
  assert.equal(anInvitation({ status: "expired" }).status, "expired");
});

test("only a pending invitation occupies a seat, and accepting does not consume a new one", () => {
  const pending = anInvitation();

  // D19/S15: la invitacion emitida reserva el lugar antes de que la persona exista como miembro.
  assert.ok(pending.occupiesSeat);
  // D25: aceptar convierte la plaza reservada en una membresia activa, el total no cambia.
  assert.ok(!pending.accept(BEFORE).occupiesSeat);
  assert.ok(!pending.revoke(BEFORE).occupiesSeat);
  assert.ok(!pending.expire(AFTER).occupiesSeat);
  assert.ok(!anInvitation({ status: "accepted" }).occupiesSeat);
  assert.ok(!anInvitation({ status: "revoked" }).occupiesSeat);
  assert.ok(!anInvitation({ status: "expired" }).occupiesSeat);
});

test("an invitation expires exactly at expiresAt, not one millisecond before", () => {
  const invitation = anInvitation();

  assert.ok(!invitation.isExpiredAt(BEFORE));
  assert.ok(invitation.isExpiredAt(AT));
  assert.ok(invitation.isExpiredAt(AFTER));

  assert.equal(invitation.accept(BEFORE).status, "accepted");

  for (const now of [AT, AFTER]) {
    assert.throws(
      () => invitation.accept(now),
      (error) => assertInvitationError(error, "InvitationExpiredError", /expired/),
    );
  }
});

test("accepting a pending invitation returns a new accepted one and leaves the original pending", () => {
  const pending = anInvitation();
  const accepted = pending.accept(BEFORE);

  assert.equal(accepted.status, "accepted");
  assert.equal(pending.status, "pending");
  assert.notEqual(accepted, pending);
  assert.ok(accepted.id.equals(pending.id));
  assert.ok(accepted.companyId.equals(pending.companyId));
  assert.ok(accepted.email.equals(pending.email));
  assert.deepEqual(roleIds(accepted), ["r-member"]);
  assert.equal(accepted.tokenHash, HASH);
  assert.equal(accepted.expiresAt.getTime(), EXPIRES_AT.getTime());
});

test("revoking a pending invitation returns a new revoked one and frees the seat", () => {
  const pending = anInvitation();
  const revoked = pending.revoke(BEFORE);

  assert.equal(revoked.status, "revoked");
  assert.equal(pending.status, "pending");
  assert.notEqual(revoked, pending);
  assert.ok(!revoked.occupiesSeat);
});

test("revoking an invitation that already expired is refused instead of recorded", () => {
  // Una invitacion pendiente pero vencida ya no se puede revocar: primero vence, y revocar
  // dejaria registrado como "revocada" una plaza que el tiempo ya libero.
  for (const now of [AT, AFTER]) {
    assert.throws(
      () => anInvitation().revoke(now),
      (error) => assertInvitationError(error, "InvitationExpiredError", /expired/),
    );
  }
});

test("expiring requires a due invitation and returns a new expired one", () => {
  const pending = anInvitation();

  assert.throws(
    () => pending.expire(BEFORE),
    (error) => assertInvitationError(error, "InvitationNotExpiredError", /expires at/),
  );

  const expired = pending.expire(AT);

  assert.equal(expired.status, "expired");
  assert.equal(pending.status, "pending");
  assert.notEqual(expired, pending);
  assert.ok(!expired.occupiesSeat);
  assert.equal(pending.expire(AFTER).status, "expired");
});

test("every terminal state refuses every transition and names both ends", () => {
  for (const status of ["accepted", "revoked", "expired"]) {
    const terminal = anInvitation({ status });

    for (const [operation, target] of [
      [() => terminal.accept(BEFORE), "accepted"],
      [() => terminal.revoke(BEFORE), "revoked"],
      [() => terminal.expire(AFTER), "expired"],
    ]) {
      assert.throws(operation, (error) => {
        assertInvitationError(error, "InvitationTransitionError");
        assert.match(error.message, new RegExp(status));
        assert.match(error.message, new RegExp(target));
        return true;
      });
    }
  }
});

test("a stored invitation is frozen and its expiry cannot be changed from outside", () => {
  const invitation = anInvitation();

  assert.throws(() => {
    invitation.status = "accepted";
  }, TypeError);
  assert.throws(() => {
    invitation.roleIds.push(new RoleId("r-owner"));
  }, TypeError);

  // El instante devuelto es una copia: tocarlo no mueve el vencimiento guardado.
  invitation.expiresAt.setTime(0);
  assert.equal(invitation.expiresAt.getTime(), EXPIRES_AT.getTime());
  assert.ok(!invitation.isExpiredAt(BEFORE));
});

test("an absent role list leaves the invitation with no roles, a present but invalid one is rejected", () => {
  const absent = new Invitation({
    id: new InvitationId("inv-1"),
    companyId: new CompanyId("c-1"),
    email: new Email("ana@example.com"),
    expiresAt: EXPIRES_AT,
    tokenHash: HASH,
  });

  assert.deepEqual(roleIds(absent), []);

  for (const value of [null, "r-owner", {}, 42]) {
    assert.throws(
      () => anInvitation({ roleIds: value }),
      (error) => assertInvitationError(error, "InvalidInvitationRoleIdsError", /roles/),
    );
  }

  for (const roleId of ["r-owner", null, 7]) {
    assert.throws(
      () => anInvitation({ roleIds: [roleId] }),
      (error) => assertInvitationError(error, "InvalidInvitationRoleIdError", /role id/),
    );
  }
});

test("the invitation keeps its roles deduplicated and frozen", () => {
  const invitation = anInvitation({
    roleIds: [new RoleId("r-member"), new RoleId("r-accountant"), new RoleId("r-member")],
  });

  assert.deepEqual(roleIds(invitation), ["r-member", "r-accountant"]);
});

test("the token hash is required, bounded, whitespace free and stored trimmed", () => {
  assert.equal(anInvitation({ tokenHash: `  ${HASH}  ` }).tokenHash, HASH);

  for (const tokenHash of [
    undefined,
    null,
    "",
    "   ",
    "a".repeat(31),
    "a".repeat(513),
    `${"a".repeat(32)} ${"b".repeat(32)}`,
    7,
  ]) {
    assert.throws(
      () => anInvitation({ tokenHash }),
      (error) => assertInvitationError(error, "InvalidInvitationTokenHashError", /token hash/),
    );
  }
});

test("the expiry instant is required and must be a real date, and so must be every now", () => {
  for (const expiresAt of [undefined, null, "2027-03-01T12:00:00.000Z", 0, new Date(Number.NaN)]) {
    assert.throws(
      () => anInvitation({ expiresAt }),
      (error) => assertInvitationError(error, "InvalidInvitationInstantError", /expiresAt/),
    );
  }

  for (const now of [undefined, null, "2027-03-01T12:00:00.000Z", 0, new Date(Number.NaN)]) {
    const invitation = anInvitation();

    for (const operation of [
      () => invitation.isExpiredAt(now),
      () => invitation.accept(now),
      () => invitation.revoke(now),
      () => invitation.expire(now),
    ]) {
      assert.throws(operation, (error) =>
        assertInvitationError(error, "InvalidInvitationInstantError", /now/),
      );
    }
  }
});

test("accepting and revoking record their instants and preserve the inviter", () => {
  const inviter = new UserId("user-inviter");
  const pending = anInvitation({ invitedByUserId: inviter });

  assert.ok(pending.invitedByUserId.equals(inviter));
  assert.equal(pending.acceptedAt, undefined);
  assert.equal(pending.revokedAt, undefined);

  const accepted = pending.accept(BEFORE);
  assert.equal(accepted.acceptedAt.getTime(), BEFORE.getTime());
  assert.equal(accepted.revokedAt, undefined);
  assert.ok(accepted.invitedByUserId.equals(inviter));

  const revoked = pending.revoke(BEFORE);
  assert.equal(revoked.revokedAt.getTime(), BEFORE.getTime());
  assert.equal(revoked.acceptedAt, undefined);
  assert.ok(revoked.invitedByUserId.equals(inviter));

  // Las fechas devueltas son copias: mutarlas no cambia el agregado.
  accepted.acceptedAt.setTime(0);
  revoked.revokedAt.setTime(0);
  assert.equal(accepted.acceptedAt.getTime(), BEFORE.getTime());
  assert.equal(revoked.revokedAt.getTime(), BEFORE.getTime());
});

test("the inviter and terminal instants are validated and consistent with the status", () => {
  for (const invitedByUserId of [null, "user-1", 7]) {
    assert.throws(
      () => anInvitation({ invitedByUserId }),
      (error) => assertInvitationError(error, "InvalidInvitationInviterError", /inviter/),
    );
  }

  for (const field of ["acceptedAt", "revokedAt"]) {
    for (const value of [null, "2027-03-01T12:00:00.000Z", 0, new Date(Number.NaN)]) {
      assert.throws(
        () => anInvitation({ [field]: value }),
        (error) => assertInvitationError(error, "InvalidInvitationInstantError", new RegExp(field)),
      );
    }
  }

  assert.throws(
    () => anInvitation({ status: "pending", acceptedAt: BEFORE }),
    (error) => assertInvitationError(error, "InvitationTimestampMismatchError", /acceptedAt/),
  );
  assert.throws(
    () => anInvitation({ status: "accepted", revokedAt: BEFORE }),
    (error) => assertInvitationError(error, "InvitationTimestampMismatchError", /revokedAt/),
  );
});
