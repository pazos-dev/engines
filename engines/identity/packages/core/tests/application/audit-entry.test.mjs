import assert from "node:assert/strict";
import test from "node:test";

import { AuditEntry } from "../../dist/index.js";
import { assertNoForbiddenFields } from "./event-assertions.mjs";

/**
 * La entrada de auditoria (D37, T13): el dato que el host escribe en `security_audit` por su propio
 * puerto. El core la declara —quien hizo que sobre que recurso, en que compania y cuando— y no la
 * escribe: el `AuditWriter` lo implementa el adaptador (T14).
 *
 * La prueba fija la forma, que es lo unico que el core puede garantizar: los campos prohibidos no
 * existen en el tipo, y lo que se le entrega al puerto queda congelado.
 */

const NOW = 1714521600000;
const TOKEN = "invitation-token-sentinel";
const PASSWORD = "correct horse";

/** La entrada que el adaptador arma para una invitacion: ids, accion y el cambio, sin el secreto. */
function anInvitationEntry(props = {}) {
  return new AuditEntry({
    action: "member.invited",
    resourceType: "invitation",
    resourceId: "invitation-1",
    occurredAt: NOW,
    actorUserId: "user-1",
    companyId: "company-1",
    changes: [{ field: "roleIds", from: "", to: "r-member" }],
    ...props,
  });
}

test("an audit entry says who did what over which resource, in which company, when, and the change", () => {
  const entry = anInvitationEntry();

  assert.equal(entry.action, "member.invited");
  assert.equal(entry.actorUserId, "user-1");
  assert.equal(entry.companyId, "company-1");
  assert.equal(entry.resourceType, "invitation");
  assert.equal(entry.resourceId, "invitation-1");
  assert.equal(entry.occurredAt, NOW);
  assert.deepEqual(entry.changes, [{ field: "roleIds", from: "", to: "r-member" }]);
});

test("an audit entry is frozen, and so is the list of changes it carries", () => {
  const entry = anInvitationEntry();

  assert.ok(Object.isFrozen(entry));
  assert.ok(Object.isFrozen(entry.changes));

  assert.throws(() => {
    entry.action = "member.removed";
  });
});

test("an audit entry has no field for a token, a hash or a password", () => {
  const entry = anInvitationEntry();

  assertNoForbiddenFields(entry);
  assert.ok(!JSON.stringify(entry).includes(TOKEN));
  assert.ok(!JSON.stringify(entry).includes(PASSWORD));
});

test("an audit entry without actor or company is still a valid entry", () => {
  // El intento de login fallido no tiene actor probado ni compania, y hay que poder auditarlo igual.
  const entry = new AuditEntry({
    action: "login.failed",
    resourceType: "user",
    resourceId: "unknown",
    occurredAt: NOW,
  });

  assert.equal(entry.actorUserId, undefined);
  assert.equal(entry.companyId, undefined);
  assert.deepEqual(entry.changes, []);
  assertNoForbiddenFields(entry);
});

test("an audit entry carries the result and the correlation id when available", () => {
  const entry = new AuditEntry({
    action: "login.succeeded",
    resourceType: "session",
    resourceId: "session-1",
    occurredAt: NOW,
    result: "accepted",
    correlationId: "correlation-1",
  });

  assert.equal(entry.result, "accepted");
  assert.equal(entry.correlationId, "correlation-1");
});

test("the named factories build accepted and rejected entries and stay frozen", () => {
  const accepted = AuditEntry.accepted({
    action: "member.invited",
    resourceType: "invitation",
    resourceId: "invitation-1",
    occurredAt: NOW,
    correlationId: "correlation-2",
  });
  const rejected = AuditEntry.rejected({
    action: "member.invited",
    resourceType: "invitation",
    resourceId: "invitation-2",
    occurredAt: NOW,
  });

  assert.equal(accepted.result, "accepted");
  assert.equal(rejected.result, "rejected");
  assert.equal(accepted.correlationId, "correlation-2");
  assert.ok(Object.isFrozen(accepted));
  assert.ok(Object.isFrozen(rejected));
  assertNoForbiddenFields(accepted);
  assertNoForbiddenFields(rejected);
});
