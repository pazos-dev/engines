import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimApplicationError,
  CompanyScope,
  IdempotencyError,
  OutboxError,
  WarrantyIntegrationError,
  createWarrantyEngine,
} from "../../dist/index.js";
import { InMemoryWarrantyPolicyStore } from "../../dist/internal.js";
import {
  customerReturnEnvelope,
  policyReference,
  quantityDeliveryEnvelope,
} from "../support/billing-warranty-fixtures.mjs";

function createIds(prefix = "id") {
  let next = 0;
  return {
    newId() {
      next += 1;
      return `${prefix}-${next}`;
    },
  };
}

function fixedClock(iso = "2026-05-01T10:00:00.000Z") {
  const instant = new Date(iso);
  return { now: () => new Date(instant.getTime()) };
}

function setup(companyId = "company-release") {
  const scope = new CompanyScope(companyId, "release-actor");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const engine = createWarrantyEngine({
    store,
    clock: fixedClock(),
    idGenerator: createIds("release"),
  });
  return { scope, store, engine };
}

function policyInput(overrides = {}) {
  return {
    name: "Standard 1 month",
    description: "Cobertura base",
    direction: "issued",
    startsOn: "manual",
    term: { length: 1, unit: "month" },
    coverage: {
      description: "Falla mecanica cubierta",
      inclusions: ["Repuesto"],
      exclusions: ["Golpe"],
    },
    replacementPolicy: "remaining",
    ...overrides,
  };
}

function snapshotRef(policyId, tracking = "quantity", policyVersion = 1) {
  return { source: "policy", policyId, policyVersion, tracking };
}

function quantitySubject(quantity = "5", sellableId = "sellable-1") {
  return { kind: "quantity", sellableId, quantity, physicalReferences: [] };
}

function unitSubject(unitId = "unit-1", sellableId = "sellable-1") {
  return { kind: "unit", sellableId, unitId, physicalReferences: [] };
}

function line(lineId, kind, quantity, overrides = {}) {
  return { lineId, kind, quantity, ...overrides };
}

function rejection(promise) {
  return promise.then(
    () => ({ name: "resolved", code: null, message: "" }),
    (error) => ({
      name: error instanceof Error ? error.name : "unknown",
      code: typeof error?.code === "string" ? error.code : null,
      message: error instanceof Error ? error.message : String(error),
      instance: error,
    }),
  );
}

async function createActiveGrant(engine, { id, policyId = "policy-active", ...overrides }) {
  await engine.policies.createPolicy(
    policyInput({
      id: policyId,
      ...(overrides.policy ?? {}),
    }),
  );
  await engine.policies.createPolicySnapshot({
    policyId,
    tracking: overrides.tracking ?? "quantity",
  });
  return engine.grants.registerManualGrant({
    id,
    direction: overrides.direction ?? "issued",
    subject: overrides.subject ?? quantitySubject("5"),
    counterpartyId: overrides.counterpartyId ?? "counterparty-1",
    snapshot: snapshotRef(policyId, overrides.tracking ?? "quantity"),
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: `manual-${id}`,
    recordedAt: overrides.recordedAt ?? "2026-01-20T00:00:00.000Z",
    startsAt: overrides.startsAt ?? "2026-02-01T00:00:00.000Z",
  });
}

async function openReviewed(engine, grantId, quantity, id, overrides = {}) {
  const opened = await engine.claims.openClaim({
    id,
    grantId,
    counterpartyId: overrides.counterpartyId ?? "counterparty-1",
    quantity,
    description: "Falla de motor",
    actorId: "actor-open",
    openedAt: overrides.openedAt ?? "2026-02-05T10:00:00.000Z",
    idempotencyKey: `open-${id}`,
    ...overrides.open,
  });
  return engine.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: overrides.reviewAt ?? "2026-02-06T09:00:00.000Z",
    idempotencyKey: `review-${opened.id}`,
  });
}

async function prepareClaim(engine, grantId, quantity, id, overrides = {}) {
  const claim = await openReviewed(engine, grantId, quantity, id, overrides);
  await engine.claims.reviseResolution({
    claimId: claim.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: overrides.reason ?? "Decision",
    lines: overrides.lines ?? [line("1", "repair", quantity)],
    recordedAt: overrides.recordedAt ?? "2026-02-07T10:00:00.000Z",
    idempotencyKey: `resolution-${claim.id}`,
  });
  return engine.claims.approveClaim({
    claimId: claim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: overrides.approveAt ?? "2026-02-07T11:00:00.000Z",
    idempotencyKey: `approve-${claim.id}`,
  });
}

test("release readiness: mixed 5-unit claim covers repair, refund terminate/preserve, replacement and reject with revision after execution", async () => {
  const { store, engine } = setup();

  await createActiveGrant(engine, {
    id: "grant-mixed",
    policyId: "policy-mixed",
    subject: quantitySubject("5"),
    startsAt: "2026-02-01T00:00:00.000Z",
  });
  const opened = await engine.claims.openClaim({
    id: "claim-mixed",
    grantId: "grant-mixed",
    counterpartyId: "counterparty-1",
    quantity: "5",
    description: "Reclamo mixto de cinco unidades",
    actorId: "actor-open",
    openedAt: "2026-02-05T10:00:00.000Z",
    idempotencyKey: "open-claim-mixed",
  });
  assert.equal(opened.status, "open");
  const review = await engine.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: "2026-02-06T09:00:00.000Z",
    idempotencyKey: "review-claim-mixed",
  });
  assert.equal(review.status, "inReview");

  const firstResolution = await engine.claims.reviseResolution({
    claimId: opened.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Revision inicial mixta",
    lines: [
      line("repair", "repair", "1"),
      line("terminate", "refund", "1", { effect: "terminate" }),
      line("preserve", "refund", "1", { effect: "preserve" }),
      line("replacement", "replacement", "1"),
      line("reject", "reject", "1", { description: "Dano por mal uso" }),
    ],
    recordedAt: "2026-02-07T10:00:00.000Z",
    idempotencyKey: "resolution-claim-mixed-1",
  });
  assert.equal(firstResolution.revision, 1);
  assert.equal(firstResolution.effectiveQuantity, "4");
  assert.equal(firstResolution.allRejected, false);

  const approved = await engine.claims.approveClaim({
    claimId: opened.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-02-07T11:00:00.000Z",
    idempotencyKey: "approve-claim-mixed",
  });
  assert.equal(approved.status, "approved");
  assert.equal(approved.version, 4);

  const afterApprove = await engine.grants.getCoverage({
    grantId: "grant-mixed",
    at: "2026-02-07T12:00:00.000Z",
  });
  assert.deepEqual(afterApprove.balance, {
    granted: "5",
    pending: "0",
    reserved: "4",
    transferred: "0",
    terminated: "0",
    available: "1",
  });

  const started = await engine.claims.startExecution({
    claimId: opened.id,
    expectedVersion: 4,
    actorId: "actor-start",
    reason: "Inicio de ejecucion",
    at: "2026-02-08T10:00:00.000Z",
    idempotencyKey: "start-claim-mixed",
  });
  assert.equal(started.status, "inExecution");
  assert.equal(started.version, 5);

  const repair = await engine.claims.confirmExecution({
    claimId: opened.id,
    expectedVersion: 5,
    lineId: "repair",
    quantity: "1",
    occurredAt: "2026-02-09T10:00:00.000Z",
    recordedAt: "2026-02-09T10:05:00.000Z",
    reference: { source: "workorder", resourceType: "work-order", resourceId: "wo-mixed" },
    actorId: "actor-exec",
    executionId: "exec-mixed-repair",
    idempotencyKey: "exec-mixed-repair-key",
  });
  assert.equal(repair.status, "inExecution");
  assert.equal(repair.version, 6);

  const afterRepair = await engine.grants.getCoverage({
    grantId: "grant-mixed",
    at: "2026-02-09T10:05:00.000Z",
  });
  assert.equal(afterRepair.balance.reserved, "3");
  assert.equal(afterRepair.balance.available, "2");
  assert.equal(afterRepair.balance.terminated, "0");

  const messagesBeforeRevision = store.outbox.listMessages().length;
  const revised = await engine.claims.reviseResolution({
    claimId: opened.id,
    expectedVersion: 6,
    actorId: "actor-resolution",
    reason: "Reembolso conservado pasa a rechazo",
    lines: [
      line("repair", "repair", "1"),
      line("terminate", "refund", "1", { effect: "terminate" }),
      line("preserve", "reject", "1", { description: "Sin cobertura" }),
      line("replacement", "replacement", "1"),
      line("reject", "reject", "1", { description: "Dano por mal uso" }),
    ],
    recordedAt: "2026-02-09T11:00:00.000Z",
    idempotencyKey: "resolution-claim-mixed-2",
  });
  assert.equal(revised.revision, 2);
  assert.equal(revised.effectiveQuantity, "3");
  const claimAfterRevision = await engine.claims.getClaim(opened.id);
  assert.equal(claimAfterRevision.status, "inExecution");
  assert.equal(claimAfterRevision.version, 7);
  assert.equal(claimAfterRevision.currentResolutionRevision, 2);
  assert.equal((await engine.claims.listResolutionRevisions(opened.id)).length, 2);
  assert.equal((await engine.claims.getClaimExecutions(opened.id)).length, 1);
  assert.equal(store.outbox.listMessages().length, messagesBeforeRevision + 1);

  const replayRevision = await engine.claims.reviseResolution({
    claimId: opened.id,
    expectedVersion: 6,
    actorId: "actor-resolution",
    reason: "Reembolso conservado pasa a rechazo",
    lines: [
      line("repair", "repair", "1"),
      line("terminate", "refund", "1", { effect: "terminate" }),
      line("preserve", "reject", "1", { description: "Sin cobertura" }),
      line("replacement", "replacement", "1"),
      line("reject", "reject", "1", { description: "Dano por mal uso" }),
    ],
    recordedAt: "2026-02-09T11:00:00.000Z",
    idempotencyKey: "resolution-claim-mixed-2",
  });
  assert.deepEqual(replayRevision, revised);
  assert.equal(store.outbox.listMessages().length, messagesBeforeRevision + 1);

  const afterRevision = await engine.grants.getCoverage({
    grantId: "grant-mixed",
    at: "2026-02-09T11:05:00.000Z",
  });
  assert.equal(afterRevision.balance.reserved, "2");
  assert.equal(afterRevision.balance.available, "3");

  const terminate = await engine.claims.confirmExecution({
    claimId: opened.id,
    expectedVersion: 7,
    lineId: "terminate",
    quantity: "1",
    occurredAt: "2026-02-10T10:00:00.000Z",
    recordedAt: "2026-02-10T10:05:00.000Z",
    reference: {
      source: "billing",
      resourceType: "refund-confirmation",
      resourceId: "refund-mixed",
    },
    actorId: "actor-exec",
    executionId: "exec-mixed-terminate",
    idempotencyKey: "exec-mixed-terminate-key",
  });
  assert.equal(terminate.status, "inExecution");
  assert.equal(terminate.version, 8);
  const afterTerminate = await engine.grants.getCoverage({
    grantId: "grant-mixed",
    at: "2026-02-10T10:05:00.000Z",
  });
  assert.deepEqual(afterTerminate.balance, {
    granted: "5",
    pending: "0",
    reserved: "1",
    transferred: "0",
    terminated: "1",
    available: "3",
  });

  const replacement = await engine.claims.confirmReplacement({
    claimId: opened.id,
    expectedVersion: 8,
    lineId: "replacement",
    quantity: "1",
    occurredAt: "2026-02-11T10:00:00.000Z",
    recordedAt: "2026-02-11T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-mixed",
    },
    successorSubject: quantitySubject("1", "sellable-2"),
    successorGrantId: "grant-mixed-successor",
    executionId: "exec-mixed-replacement",
    transferId: "transfer-mixed",
    actorId: "actor-exec",
    idempotencyKey: "replace-mixed-key",
  });
  assert.equal(replacement.claim.status, "resolved");
  assert.equal(replacement.claim.version, 9);
  assert.equal(replacement.successorGrant.id, "grant-mixed-successor");
  assert.equal(replacement.successorGrant.origin, "replacement");
  assert.equal(replacement.successorGrant.replacementProvenance.previousGrantId, "grant-mixed");
  assert.equal(replacement.successorGrant.replacementProvenance.claimId, "claim-mixed");
  assert.equal(replacement.transfer.quantity, "1");
  assert.equal(replacement.sourceBalance.transferred, "1");
  assert.equal(replacement.sourceBalance.terminated, "1");
  assert.equal(replacement.sourceBalance.available, "3");
  assert.equal(replacement.sourceBalance.reserved, "0");

  assert.equal((await engine.claims.getClaimExecutions(opened.id)).length, 3);
  assert.deepEqual(
    (await engine.claims.getClaim(opened.id)).history.map((entry) => entry.newStatus),
    ["inReview", "approved", "inExecution", "resolved"],
  );

  const topics = store.outbox.listMessages().map((message) => message.topic);
  for (const topic of [
    "warranty.claim-opened",
    "warranty.claim-approved",
    "warranty.claim-resolved",
    "warranty.resolution-revised",
    "warranty.execution-confirmed",
    "warranty.coverage-terminated",
    "warranty.grant-registered",
    "warranty.coverage-transferred",
  ]) {
    assert.ok(topics.includes(topic), `expected outbox topic ${topic}`);
  }
  assert.equal(topics.filter((topic) => topic === "warranty.claim-resolved").length, 1);
});

test("release readiness: unit replacement to a different unit, successor chain and pre-delivery expiry", async () => {
  const { engine } = setup("company-replacement");

  await engine.policies.createPolicy(
    policyInput({ id: "policy-unit", startsOn: "manual", term: { length: 1, unit: "month" } }),
  );
  await engine.policies.createPolicySnapshot({ policyId: "policy-unit", tracking: "unit" });
  await engine.grants.registerManualGrant({
    id: "grant-unit-1",
    direction: "issued",
    subject: unitSubject("unit-1"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-unit", "unit"),
    actorId: "actor-grant",
    reason: "Alta unitaria",
    idempotencyKey: "manual-grant-unit-1",
    recordedAt: "2026-01-20T00:00:00.000Z",
    startsAt: "2026-02-01T00:00:00.000Z",
  });

  const firstClaim = await prepareClaim(engine, "grant-unit-1", "1", "claim-unit-1", {
    lines: [line("1", "replacement", "1")],
  });
  const firstReplacement = await engine.claims.confirmReplacement({
    claimId: firstClaim.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-02-10T10:00:00.000Z",
    recordedAt: "2026-02-10T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-unit-1",
    },
    successorSubject: unitSubject("unit-2", "sellable-2"),
    successorGrantId: "grant-unit-2",
    executionId: "exec-unit-replacement-1",
    transferId: "transfer-unit-1",
    actorId: "actor-exec",
    idempotencyKey: "replace-unit-1-key",
  });
  assert.equal(firstReplacement.claim.status, "resolved");
  assert.equal(firstReplacement.successorGrant.id, "grant-unit-2");
  assert.equal(firstReplacement.successorGrant.subject.kind, "unit");
  assert.equal(firstReplacement.successorGrant.subject.unitId, "unit-2");
  assert.notEqual(firstReplacement.successorGrant.subject.unitId, "unit-1");
  assert.equal(
    firstReplacement.successorGrant.replacementProvenance.previousGrantId,
    "grant-unit-1",
  );
  assert.equal(
    (await engine.grants.getCoverage({ grantId: "grant-unit-1", at: "2026-02-11T00:00:00.000Z" }))
      .status,
    "replaced",
  );

  const secondClaim = await prepareClaim(engine, "grant-unit-2", "1", "claim-unit-2", {
    openedAt: "2026-02-11T10:00:00.000Z",
    reviewAt: "2026-02-11T11:00:00.000Z",
    recordedAt: "2026-02-11T12:00:00.000Z",
    approveAt: "2026-02-11T13:00:00.000Z",
    lines: [line("1", "replacement", "1")],
  });
  const secondReplacement = await engine.claims.confirmReplacement({
    claimId: secondClaim.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-02-15T10:00:00.000Z",
    recordedAt: "2026-02-15T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-unit-2",
    },
    successorSubject: unitSubject("unit-3", "sellable-2"),
    successorGrantId: "grant-unit-3",
    executionId: "exec-unit-replacement-2",
    transferId: "transfer-unit-2",
    actorId: "actor-exec",
    idempotencyKey: "replace-unit-2-key",
  });
  assert.equal(secondReplacement.claim.status, "resolved");
  assert.equal(
    secondReplacement.successorGrant.replacementProvenance.previousGrantId,
    "grant-unit-2",
  );
  const chain = await engine.claims.getReplacementHistory({ grantId: "grant-unit-2" });
  assert.equal(chain.length, 1);
  assert.equal(chain[0].sourceGrantId, "grant-unit-2");
  assert.equal(chain[0].successorGrantId, "grant-unit-3");
  assert.equal((await engine.claims.getReplacementHistory({ grantId: "grant-unit-1" })).length, 1);

  const cycleClaim = await prepareClaim(engine, "grant-unit-3", "1", "claim-unit-cycle", {
    openedAt: "2026-02-16T10:00:00.000Z",
    reviewAt: "2026-02-16T11:00:00.000Z",
    recordedAt: "2026-02-16T12:00:00.000Z",
    approveAt: "2026-02-16T13:00:00.000Z",
    lines: [line("1", "replacement", "1")],
  });
  const cycle = await rejection(
    engine.claims.confirmReplacement({
      claimId: cycleClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "1",
      occurredAt: "2026-02-17T10:00:00.000Z",
      recordedAt: "2026-02-17T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-unit-cycle",
      },
      successorSubject: unitSubject("unit-1", "sellable-2"),
      successorGrantId: "grant-unit-1",
      executionId: "exec-unit-cycle",
      transferId: "transfer-unit-cycle",
      actorId: "actor-exec",
      idempotencyKey: "replace-unit-cycle-key",
    }),
  );
  assert.equal(cycle.name, "ClaimReplacementCycleError");
  assert.equal((await engine.claims.getClaim(cycleClaim.id)).status, "approved");

  // Vencimiento previo a la entrega: continuidad `remaining` deja el sucesor vencido sin cobertura.
  const expiredGrant = await createActiveGrant(engine, {
    id: "grant-pre-delivery",
    policyId: "policy-pre-delivery",
    subject: quantitySubject("1"),
    startsAt: "2026-02-01T00:00:00.000Z",
  });
  assert.ok(expiredGrant.endsAt < "2026-03-02T00:00:00.000Z");
  const expiredClaim = await prepareClaim(engine, expiredGrant.id, "1", "claim-pre-delivery", {
    openedAt: "2026-02-10T10:00:00.000Z",
    reviewAt: "2026-02-11T09:00:00.000Z",
    recordedAt: "2026-02-11T10:00:00.000Z",
    approveAt: "2026-02-11T11:00:00.000Z",
    lines: [line("1", "replacement", "1")],
  });
  const expiredReplacement = await engine.claims.confirmReplacement({
    claimId: expiredClaim.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-04-05T10:00:00.000Z",
    recordedAt: "2026-04-06T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-pre-delivery",
    },
    successorSubject: quantitySubject("1", "sellable-2"),
    successorGrantId: "grant-pre-delivery-successor",
    executionId: "exec-pre-delivery",
    transferId: "transfer-pre-delivery",
    actorId: "actor-exec",
    idempotencyKey: "replace-pre-delivery-key",
  });
  const successor = expiredReplacement.successorGrant;
  assert.equal(successor.startsAt, "2026-04-05T10:00:00.000Z");
  assert.ok(Date.parse(successor.endsAt) <= Date.parse(successor.startsAt));
  const expiredCoverage = await engine.grants.getCoverage({
    grantId: successor.id,
    at: "2026-04-07T00:00:00.000Z",
  });
  assert.equal(expiredCoverage.status, "expired");
  assert.equal(expiredCoverage.balance.available, "0");
  const lateWithoutAuthorization = await rejection(
    engine.claims.openClaim({
      grantId: successor.id,
      counterpartyId: "counterparty-1",
      quantity: "1",
      description: "Reclamo tardio",
      actorId: "actor-open",
      openedAt: "2026-04-07T00:00:00.000Z",
      idempotencyKey: "open-late-expired",
    }),
  );
  assert.equal(lateWithoutAuthorization.name, "ClaimExternalAuthorizationRequiredError");
});

test("release readiness: frozen snapshots, issued/received independence, leap calendar, expiry during open claim, invoice/activation/null/manual/import and return facts", async () => {
  const { store, engine } = setup("company-lifecycle");

  // Politica desactivada conserva snapshots congelados y permite usarlos; no permite crear otros.
  await engine.policies.createPolicy(
    policyInput({ id: "policy-frozen", term: { length: 1, unit: "month" } }),
  );
  await engine.policies.createPolicySnapshot({
    policyId: "policy-frozen",
    tracking: "quantity",
  });
  await engine.grants.registerManualGrant({
    id: "grant-frozen-1",
    direction: "issued",
    subject: quantitySubject("1"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-frozen"),
    actorId: "actor-grant",
    reason: "Alta antes de baja",
    idempotencyKey: "manual-grant-frozen-1",
    recordedAt: "2026-01-10T00:00:00.000Z",
    startsAt: "2026-02-01T00:00:00.000Z",
  });
  await engine.policies.deactivatePolicy("policy-frozen");
  assert.equal((await engine.policies.getPolicy("policy-frozen")).active, false);
  await assert.rejects(
    engine.policies.createPolicySnapshot({ policyId: "policy-frozen", tracking: "unit" }),
    (error) => error.name === "PolicyInactiveError",
  );
  await engine.grants.registerManualGrant({
    id: "grant-frozen-2",
    direction: "issued",
    subject: quantitySubject("1"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-frozen"),
    actorId: "actor-grant",
    reason: "Alta con snapshot congelado",
    idempotencyKey: "manual-grant-frozen-2",
    recordedAt: "2026-01-11T00:00:00.000Z",
    startsAt: "2026-02-01T00:00:00.000Z",
  });
  const frozenSnapshot = await engine.policies.getPolicySnapshot({
    policyId: "policy-frozen",
    policyVersion: 1,
    tracking: "quantity",
  });
  assert.deepEqual(frozenSnapshot.term, { length: 1, unit: "month" });
  assert.deepEqual((await engine.grants.getGrant("grant-frozen-2")).snapshot.term, {
    length: 1,
    unit: "month",
  });

  // Misma unidad: garantias issued y received independientes; terminar la issued no toca received.
  await engine.policies.createPolicy(policyInput({ id: "policy-received", direction: "received" }));
  await engine.policies.createPolicySnapshot({ policyId: "policy-received", tracking: "unit" });
  await engine.policies.createPolicySnapshot({ policyId: "policy-received", tracking: "quantity" });
  await engine.policies.createPolicy(policyInput({ id: "policy-issued-unit" }));
  await engine.policies.createPolicySnapshot({ policyId: "policy-issued-unit", tracking: "unit" });
  await engine.grants.registerManualGrant({
    id: "grant-shared-issued",
    direction: "issued",
    subject: unitSubject("unit-shared"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-issued-unit", "unit"),
    actorId: "actor-grant",
    reason: "Alta emitida",
    idempotencyKey: "manual-shared-issued",
    recordedAt: "2026-01-12T00:00:00.000Z",
    startsAt: "2026-02-01T00:00:00.000Z",
  });
  await engine.grants.registerManualGrant({
    id: "grant-shared-received",
    direction: "received",
    subject: unitSubject("unit-shared"),
    counterpartyId: "supplier-1",
    snapshot: snapshotRef("policy-received", "unit"),
    actorId: "actor-grant",
    reason: "Alta recibida",
    idempotencyKey: "manual-shared-received",
    recordedAt: "2026-01-12T00:00:00.000Z",
    startsAt: "2026-02-01T00:00:00.000Z",
  });
  const sameUnit = await engine.grants.findGrantsByUnit("unit-shared");
  assert.deepEqual(sameUnit.map((grant) => grant.id).toSorted(), [
    "grant-shared-issued",
    "grant-shared-received",
  ]);
  const sharedClaim = await prepareClaim(engine, "grant-shared-issued", "1", "claim-shared", {
    counterpartyId: "counterparty-1",
    lines: [line("1", "refund", "1", { effect: "terminate" })],
  });
  await engine.claims.confirmExecution({
    claimId: sharedClaim.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-02-12T10:00:00.000Z",
    recordedAt: "2026-02-12T10:05:00.000Z",
    reference: {
      source: "billing",
      resourceType: "refund-confirmation",
      resourceId: "refund-shared",
    },
    actorId: "actor-exec",
    executionId: "exec-shared-terminate",
    idempotencyKey: "exec-shared-terminate-key",
  });
  assert.equal(
    (
      await engine.grants.getCoverage({
        grantId: "grant-shared-issued",
        at: "2026-02-13T00:00:00.000Z",
      })
    ).status,
    "terminated",
  );
  const receivedCoverage = await engine.grants.getCoverage({
    grantId: "grant-shared-received",
    at: "2026-02-13T00:00:00.000Z",
  });
  assert.equal(receivedCoverage.status, "active");
  assert.equal(receivedCoverage.balance.available, "1");

  // Calendario bisiesto y clamp de mes.
  await engine.policies.createPolicy(
    policyInput({ id: "policy-leap", term: { length: 1, unit: "year" } }),
  );
  await engine.policies.createPolicySnapshot({ policyId: "policy-leap", tracking: "quantity" });
  const leapGrant = await engine.grants.registerManualGrant({
    id: "grant-leap",
    direction: "issued",
    subject: quantitySubject("1"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-leap"),
    actorId: "actor-grant",
    reason: "Alta bisiesta",
    idempotencyKey: "manual-grant-leap",
    recordedAt: "2028-02-01T00:00:00.000Z",
    startsAt: "2028-02-29T12:00:00.000Z",
  });
  assert.equal(leapGrant.endsAt, "2029-02-28T12:00:00.000Z");
  await engine.policies.createPolicy(
    policyInput({ id: "policy-month-clamp", term: { length: 1, unit: "month" } }),
  );
  await engine.policies.createPolicySnapshot({
    policyId: "policy-month-clamp",
    tracking: "quantity",
  });
  const clampGrant = await engine.grants.registerManualGrant({
    id: "grant-month-clamp",
    direction: "issued",
    subject: quantitySubject("1"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-month-clamp"),
    actorId: "actor-grant",
    reason: "Alta fin de mes",
    idempotencyKey: "manual-grant-clamp",
    recordedAt: "2026-01-01T00:00:00.000Z",
    startsAt: "2026-01-31T09:30:00.000Z",
  });
  assert.equal(clampGrant.endsAt, "2026-02-28T09:30:00.000Z");

  // Caducidad durante reclamo: abierto vigente sigue su ciclo despues del vencimiento.
  await engine.policies.createPolicy(policyInput({ id: "policy-expire-claim" }));
  await engine.policies.createPolicySnapshot({
    policyId: "policy-expire-claim",
    tracking: "quantity",
  });
  await engine.grants.registerManualGrant({
    id: "grant-expire-claim",
    direction: "issued",
    subject: quantitySubject("1"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-expire-claim"),
    actorId: "actor-grant",
    reason: "Alta para vencer en reclamo",
    idempotencyKey: "manual-grant-expire-claim",
    recordedAt: "2026-01-14T00:00:00.000Z",
    startsAt: "2026-01-15T00:00:00.000Z",
  });
  const expiringClaim = await engine.claims.openClaim({
    id: "claim-expire-open",
    grantId: "grant-expire-claim",
    counterpartyId: "counterparty-1",
    quantity: "1",
    description: "Falla antes del vencimiento",
    actorId: "actor-open",
    openedAt: "2026-02-10T10:00:00.000Z",
    idempotencyKey: "open-claim-expire",
  });
  await engine.claims.startClaimReview({
    claimId: expiringClaim.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: "2026-02-20T09:00:00.000Z",
    idempotencyKey: "review-claim-expire",
  });
  await engine.claims.reviseResolution({
    claimId: expiringClaim.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Reparacion aprobada",
    lines: [line("1", "repair", "1")],
    recordedAt: "2026-02-20T10:00:00.000Z",
    idempotencyKey: "resolution-claim-expire",
  });
  await engine.claims.approveClaim({
    claimId: expiringClaim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-02-21T10:00:00.000Z",
    idempotencyKey: "approve-claim-expire",
  });
  const resolvedExpiredClaim = await engine.claims.confirmExecution({
    claimId: expiringClaim.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-02-22T10:00:00.000Z",
    recordedAt: "2026-02-22T10:05:00.000Z",
    reference: {
      source: "workorder",
      resourceType: "work-order",
      resourceId: "wo-expire-claim",
    },
    actorId: "actor-exec",
    executionId: "exec-expire-claim",
    idempotencyKey: "exec-expire-claim-key",
  });
  assert.equal(resolvedExpiredClaim.status, "resolved");
  assert.equal(
    (
      await engine.grants.getCoverage({
        grantId: "grant-expire-claim",
        at: "2026-02-22T10:05:00.000Z",
      })
    ).status,
    "expired",
  );

  // Factura parcial, activacion por contrato host y pendiente nulo.
  await engine.policies.createPolicy(
    policyInput({ id: "policy-invoice", startsOn: "invoice", term: { length: 2, unit: "month" } }),
  );
  await engine.policies.createPolicySnapshot({ policyId: "policy-invoice", tracking: "quantity" });
  await engine.grants.registerGrant({
    id: "grant-invoice",
    direction: "issued",
    subject: quantitySubject("10"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-invoice"),
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-invoice-release",
      sourceDocumentId: "doc-invoice-release",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-15T00:00:00.000Z",
  });
  const invoiceBefore = await engine.grants.getCoverage({
    grantId: "grant-invoice",
    at: "2026-04-04T00:00:00.000Z",
  });
  assert.equal(invoiceBefore.status, "pending");
  assert.equal(invoiceBefore.balance.pending, "10");
  assert.equal(invoiceBefore.balance.available, "0");
  await engine.grants.activateFromInvoiceFact({
    grantId: "grant-invoice",
    factId: "invoice-slice-1",
    sourceDocumentId: "sale-invoice-release",
    sourceLineId: "line-1",
    occurredAt: "2026-04-05T12:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
    idempotencyKey: "invoice-release-slice-1",
    recordedAt: "2026-04-05T12:01:00.000Z",
  });
  const invoiceFirst = await engine.grants.getCoverage({
    grantId: "grant-invoice",
    at: "2026-04-06T00:00:00.000Z",
  });
  assert.equal(invoiceFirst.status, "active");
  assert.equal(invoiceFirst.balance.pending, "6");
  assert.equal(invoiceFirst.balance.available, "4");
  await engine.grants.activateFromInvoiceFact({
    grantId: "grant-invoice",
    factId: "invoice-slice-2",
    sourceDocumentId: "sale-invoice-release",
    sourceLineId: "line-1",
    occurredAt: "2026-04-10T12:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "6" },
    idempotencyKey: "invoice-release-slice-2",
    recordedAt: "2026-04-10T12:01:00.000Z",
  });
  const invoiceSecond = await engine.grants.getCoverage({
    grantId: "grant-invoice",
    at: "2026-04-11T00:00:00.000Z",
  });
  assert.equal(invoiceSecond.balance.pending, "0");
  assert.equal(invoiceSecond.balance.available, "10");

  await engine.policies.createPolicy(
    policyInput({ id: "policy-activation", startsOn: "activation" }),
  );
  await engine.policies.createPolicySnapshot({
    policyId: "policy-activation",
    tracking: "quantity",
  });
  await engine.grants.registerGrant({
    id: "grant-activation",
    direction: "issued",
    subject: quantitySubject("2"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-activation"),
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-activation-release",
      sourceDocumentId: "doc-activation-release",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-16T00:00:00.000Z",
  });
  const activated = await engine.grants.activateFromActivationFact({
    grantId: "grant-activation",
    factId: "activation-release-1",
    sourceDocumentId: "act-doc-release",
    sourceLineId: "line-1",
    occurredAt: "2026-04-08T08:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "2" },
    actorId: "actor-activation",
    reason: "Activacion en mostrador",
    idempotencyKey: "activation-release-key",
    recordedAt: "2026-04-08T08:01:00.000Z",
  });
  assert.equal(activated.startsAt, "2026-04-08T08:00:00.000Z");
  assert.equal(activated.endsAt, "2026-05-08T08:00:00.000Z");
  assert.equal(activated.balance.available, "2");

  await engine.grants.registerGrant({
    id: "grant-null-pending",
    direction: "issued",
    subject: quantitySubject("1"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-frozen"),
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-null-release",
      sourceDocumentId: "doc-null-release",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-17T00:00:00.000Z",
    occurredAt: null,
  });
  const pendingNull = await engine.grants.getCoverage({
    grantId: "grant-null-pending",
    at: "2026-06-01T00:00:00.000Z",
  });
  assert.equal(pendingNull.status, "pending");
  assert.equal(typeof pendingNull.pendingReason, "string");
  assert.equal(pendingNull.startsAt, undefined);
  await assert.rejects(
    engine.grants.activateGrant({
      grantId: "grant-null-pending",
      startsAt: null,
      idempotencyKey: "activate-null-missing-reason",
      recordedAt: "2026-05-02T00:00:00.000Z",
    }),
    (error) => error.name === "GrantPendingReasonRequiredError",
  );
  const pendingReason = await engine.grants.activateGrant({
    grantId: "grant-null-pending",
    startsAt: null,
    pendingReason: "esperando fecha de entrega",
    actorId: "actor-activation",
    reason: "Fecha aun desconocida",
    idempotencyKey: "activate-null-reason",
    recordedAt: "2026-05-02T00:00:00.000Z",
  });
  assert.equal(pendingReason.status, "pending");
  assert.equal(pendingReason.pendingReason, "esperando fecha de entrega");
  assert.equal(pendingReason.startsAt, undefined);

  // Alta manual idempotente/conflictiva e importacion historica verificada.
  const manualInput = {
    id: "grant-manual-release",
    direction: "issued",
    subject: quantitySubject("2.50"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-frozen"),
    actorId: "actor-manual",
    reason: "Alta manual de release",
    idempotencyKey: "manual-release-key",
    recordedAt: "2026-01-18T00:00:00.000Z",
    startsAt: "2026-02-01T00:00:00.000Z",
  };
  const manual = await engine.grants.registerManualGrant(manualInput);
  const manualReplay = await engine.grants.registerManualGrant({
    ...manualInput,
    recordedAt: "2026-01-19T00:00:00.000Z",
  });
  assert.deepEqual(manualReplay, manual);
  const manualConflict = await rejection(
    engine.grants.registerManualGrant({ ...manualInput, subject: quantitySubject("9") }),
  );
  assert.equal(manualConflict.name, "IdempotencyKeyConflictError");
  assert.equal(manualConflict.code, "IDEMPOTENCY_KEY_CONFLICT");
  assert.equal(
    store.outbox.listMessages().filter((message) => message.aggregateId === manual.id).length,
    1,
  );

  await engine.grants.importGrant({
    id: "grant-import-expired",
    direction: "issued",
    subject: quantitySubject("1"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-frozen"),
    actorId: "actor-import",
    reason: "Importacion historica vencida",
    sourceFact: {
      producer: "host-import",
      factKind: "historical-order",
      factId: "fact-import-expired",
      sourceDocumentId: "doc-import-expired",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-19T00:00:00.000Z",
    occurredAt: "2024-01-15T00:00:00.000Z",
    startsAt: "2024-01-15T00:00:00.000Z",
    historicalState: "expired",
    historicalFactVerified: true,
  });
  const importedExpired = await engine.grants.getGrant("grant-import-expired");
  assert.equal(importedExpired.origin, "import");
  assert.equal(importedExpired.recordedAt, "2026-01-19T00:00:00.000Z");
  assert.equal(importedExpired.endsAt, "2024-02-15T00:00:00.000Z");
  assert.equal(
    (
      await engine.grants.getCoverage({
        grantId: importedExpired.id,
        at: "2024-03-01T00:00:00.000Z",
      })
    ).status,
    "expired",
  );
  await engine.grants.importGrant({
    id: "grant-import-annulled",
    direction: "issued",
    subject: quantitySubject("1"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-frozen"),
    actorId: "actor-import",
    reason: "Importacion historica anulada",
    sourceFact: {
      producer: "host-import",
      factKind: "historical-order",
      factId: "fact-import-annulled",
      sourceDocumentId: "doc-import-annulled",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-19T00:00:00.000Z",
    occurredAt: "2024-02-01T00:00:00.000Z",
    startsAt: "2024-02-01T00:00:00.000Z",
    historicalState: "annulled",
    historicalFactVerified: true,
  });
  assert.equal(
    (
      await engine.grants.getCoverage({
        grantId: "grant-import-annulled",
        at: "2024-04-01T00:00:00.000Z",
      })
    ).status,
    "cancelled",
  );
  await assert.rejects(
    engine.grants.importGrant({
      id: "grant-import-unverified",
      direction: "issued",
      subject: quantitySubject("1"),
      counterpartyId: "counterparty-1",
      snapshot: snapshotRef("policy-frozen"),
      actorId: "actor-import",
      reason: "Importacion sin verificar",
      sourceFact: {
        producer: "host-import",
        factKind: "historical-order",
        factId: "fact-import-unverified",
        sourceDocumentId: "doc-import-unverified",
        sourceLineId: "line-1",
      },
      recordedAt: "2026-01-19T00:00:00.000Z",
      occurredAt: "2024-02-01T00:00:00.000Z",
      startsAt: "2024-02-01T00:00:00.000Z",
      historicalState: "expired",
      historicalFactVerified: false,
    }),
    (error) => error.name === "GrantHistoricalFactNotVerifiedError",
  );

  // Devolucion: no crea garantia, guarda inbox ignorado y replay devuelve el mismo resultado.
  const grantsBeforeReturn = (await engine.grants.listGrants({ page: { limit: 100, total: true } }))
    .total;
  const returnEnvelope = customerReturnEnvelope(
    {},
    { companyId: "company-lifecycle", messageId: "release-return-1" },
  );
  const returned = await engine.facts.consumeBillingFact(returnEnvelope);
  assert.equal(returned.outcome, "no-grant");
  assert.equal(returned.reason, "return-fact");
  const replayReturn = await engine.facts.consumeBillingFact(returnEnvelope);
  assert.deepEqual(replayReturn, returned);
  assert.equal(
    (await engine.grants.listGrants({ page: { limit: 100, total: true } })).total,
    grantsBeforeReturn,
  );
  const inboxReturn = await store.inbox.find({
    producer: "billing",
    consumer: "warranty",
    messageId: "release-return-1",
  });
  assert.equal(inboxReturn.status, "ignored");
  assert.deepEqual(inboxReturn.result, returned);
});

test("release readiness: inbox duplicate/out-of-order/rollback, outbox conflict/rollback, serialized concurrent claims and durable business identity", async () => {
  const { scope, store, engine } = setup("company-inbox");

  // Fuera de orden: el snapshot referenciado aun no existe -> pendiente con rollback total.
  const pendingEnvelope = quantityDeliveryEnvelope(
    { warrantyPolicy: policyReference("quantity") },
    { companyId: "company-inbox", messageId: "release-order-pending" },
  );
  const initialOutbox = store.outbox.listMessages().length;
  const pendingError = await rejection(engine.facts.consumeBillingFact(pendingEnvelope));
  assert.equal(pendingError.name, "WarrantyFactSnapshotPendingError");
  assert.ok(pendingError.instance instanceof WarrantyIntegrationError);
  assert.equal(pendingError.instance.classification, "pending");
  assert.equal((await engine.grants.listGrants({ page: { limit: 100, total: true } })).total, 0);
  assert.equal(
    await store.inbox.find({
      producer: "billing",
      consumer: "warranty",
      messageId: "release-order-pending",
    }),
    null,
  );
  assert.equal(store.outbox.listMessages().length, initialOutbox);

  await engine.policies.createPolicy(
    policyInput({ id: "pol-ref", name: "Referenced policy", startsOn: "delivery" }),
  );
  await engine.policies.createPolicySnapshot({ policyId: "pol-ref", tracking: "quantity" });

  const consumed = await engine.facts.consumeBillingFact(pendingEnvelope);
  assert.equal(consumed.outcome, "grant");
  const replay = await engine.facts.consumeBillingFact(pendingEnvelope);
  assert.deepEqual(replay, consumed);
  assert.equal((await engine.grants.listGrants({ page: { limit: 100, total: true } })).total, 1);
  assert.equal(
    store.outbox.listMessages().filter((message) => message.topic === "warranty.grant-registered")
      .length,
    1,
  );

  // Duplicado semantico con otro messageId: identidad durable de hecho de origen.
  const duplicateFact = quantityDeliveryEnvelope(
    { warrantyPolicy: policyReference("quantity") },
    { companyId: "company-inbox", messageId: "release-order-duplicate-message" },
  );
  const duplicateResult = await engine.facts.consumeBillingFact(duplicateFact);
  assert.deepEqual(duplicateResult, consumed);
  assert.equal((await engine.grants.listGrants({ page: { limit: 100, total: true } })).total, 1);
  assert.equal(
    store.outbox.listMessages().filter((message) => message.topic === "warranty.grant-registered")
      .length,
    1,
  );

  // Mismo messageId con payload distinto: conflicto tipado sin efecto nuevo.
  const conflictEnvelope = quantityDeliveryEnvelope(
    { quantity: "2", warrantyPolicy: policyReference("quantity") },
    { companyId: "company-inbox", messageId: "release-order-pending" },
  );
  const conflict = await rejection(engine.facts.consumeBillingFact(conflictEnvelope));
  assert.equal(conflict.name, "IdempotencyKeyConflictError");
  assert.ok(conflict.instance instanceof IdempotencyError);
  assert.equal(conflict.code, "IDEMPOTENCY_KEY_CONFLICT");
  assert.deepEqual(
    (
      await store.inbox.find({
        producer: "billing",
        consumer: "warranty",
        messageId: "release-order-pending",
      })
    ).result,
    consumed,
  );
  assert.equal((await engine.grants.listGrants({ page: { limit: 100, total: true } })).total, 1);

  // Conflicto de outbox: no se duplica el mensaje ni por id ni por clave idempotente.
  const outboxMessage = store.outbox
    .listMessages()
    .find((message) => message.topic === "warranty.grant-registered");
  const duplicateOutbox = await rejection(
    store.run(scope, () =>
      store.outbox.enqueue({
        id: outboxMessage.id,
        topic: outboxMessage.topic,
        aggregateId: outboxMessage.aggregateId,
        idempotencyKey: outboxMessage.idempotencyKey,
        payload: outboxMessage.payload,
      }),
    ),
  );
  assert.equal(duplicateOutbox.name, "OutboxDuplicateMessageError");
  assert.ok(duplicateOutbox.instance instanceof OutboxError);
  assert.equal(duplicateOutbox.code, "OUTBOX_DUPLICATE_MESSAGE");

  // Concurrencia entre dos reclamos sobre el mismo grant: el store serializa y solo uno reserva.
  await engine.policies.createPolicy(policyInput({ id: "policy-concurrent" }));
  await engine.policies.createPolicySnapshot({
    policyId: "policy-concurrent",
    tracking: "quantity",
  });
  await engine.grants.registerManualGrant({
    id: "grant-concurrent",
    direction: "issued",
    subject: quantitySubject("5"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("policy-concurrent"),
    actorId: "actor-grant",
    reason: "Alta concurrencia",
    idempotencyKey: "manual-grant-concurrent",
    recordedAt: "2026-01-20T00:00:00.000Z",
    startsAt: "2026-02-01T00:00:00.000Z",
  });
  const firstOpen = await openReviewed(engine, "grant-concurrent", "3", "claim-concurrent-1");
  const secondOpen = await openReviewed(engine, "grant-concurrent", "3", "claim-concurrent-2");
  await engine.claims.reviseResolution({
    claimId: firstOpen.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Reparacion 3",
    lines: [line("1", "repair", "3")],
    recordedAt: "2026-02-07T10:00:00.000Z",
    idempotencyKey: "resolution-concurrent-1",
  });
  await engine.claims.reviseResolution({
    claimId: secondOpen.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Reparacion 3",
    lines: [line("1", "repair", "3")],
    recordedAt: "2026-02-07T10:00:00.000Z",
    idempotencyKey: "resolution-concurrent-2",
  });
  const approvalInputs = [
    {
      claimId: firstOpen.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-02-07T11:00:00.000Z",
      idempotencyKey: "approve-concurrent-1",
    },
    {
      claimId: secondOpen.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-02-07T11:00:00.000Z",
      idempotencyKey: "approve-concurrent-2",
    },
  ];
  const approvals = await Promise.allSettled([
    engine.claims.approveClaim(approvalInputs[0]),
    engine.claims.approveClaim(approvalInputs[1]),
  ]);
  assert.deepEqual(approvals.map((entry) => entry.status).toSorted(), ["fulfilled", "rejected"]);
  const winnerIndex = approvals.findIndex((entry) => entry.status === "fulfilled");
  const loserIndex = winnerIndex === 0 ? 1 : 0;
  const winner = approvals[winnerIndex].value;
  const loserRejection = approvals[loserIndex].reason;
  assert.equal(winner.status, "approved");
  assert.equal(loserRejection.name, "ClaimInsufficientCoverageError");
  assert.ok(loserRejection instanceof ClaimApplicationError);
  assert.equal(
    loserRejection.message,
    "claim quantity 3 exceeds available coverage 2 for grant grant-concurrent",
  );
  const loserInput = approvalInputs[loserIndex];
  const loser = await engine.claims.getClaim(loserInput.claimId);
  assert.equal(loser.status, "inReview");
  assert.equal(loser.version, 3);
  const concurrentCoverage = await engine.grants.getCoverage({
    grantId: "grant-concurrent",
    at: "2026-02-07T11:05:00.000Z",
  });
  assert.equal(concurrentCoverage.balance.reserved, "3");
  assert.equal(concurrentCoverage.balance.available, "2");
  assert.equal(
    store.outbox.listMessages().filter((message) => message.topic === "warranty.claim-approved")
      .length,
    1,
  );

  // Rollback del perdedor deja la clave idempotente reintentable tras liberar cobertura.
  const cancelled = await engine.claims.cancelClaim({
    claimId: winner.id,
    expectedVersion: 4,
    actorId: "actor-cancel",
    reason: "Liberar cobertura para reintento",
    at: "2026-02-07T12:00:00.000Z",
    idempotencyKey: "cancel-concurrent-1",
  });
  assert.equal(cancelled.status, "cancelled");
  const retried = await engine.claims.approveClaim({
    ...loserInput,
    at: "2026-02-07T12:30:00.000Z",
  });
  assert.equal(retried.status, "approved");
  const finalCoverage = await engine.grants.getCoverage({
    grantId: "grant-concurrent",
    at: "2026-02-07T12:35:00.000Z",
  });
  assert.equal(finalCoverage.balance.reserved, "3");
  assert.equal(finalCoverage.balance.available, "2");
});
