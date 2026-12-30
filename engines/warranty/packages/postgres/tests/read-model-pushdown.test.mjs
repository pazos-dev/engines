import test from "node:test";
import assert from "node:assert/strict";
import { CompanyScope, createWarrantyEngine } from "@pazos-dev/warranty-core";
import { InMemoryWarrantyPolicyStore } from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";

const STATUSES = ["pending", "active", "expired", "cancelled", "terminated", "replaced"];
const SWEEP_AT = [
  "2026-01-31T00:00:00.000Z",
  "2026-02-03T12:00:00.000Z",
  "2026-02-16T00:00:00.000Z",
  "2026-02-20T12:00:00.000Z",
  "2026-02-21T00:00:00.000Z",
  "2026-03-02T00:00:00.000Z",
  "2026-03-16T00:00:00.000Z",
  "2026-05-15T00:00:00.000Z",
  "2026-06-02T00:00:00.000Z",
];

function createIds(prefix = "id") {
  let next = 0;
  return {
    newId() {
      next += 1;
      return `${prefix}-${next}`;
    },
  };
}

function createEngine(store, prefix) {
  return createWarrantyEngine({
    store,
    clock: { now: () => new Date("2026-03-15T12:00:00.000Z") },
    idGenerator: createIds(prefix),
  });
}

function policyInput(overrides = {}) {
  return {
    name: "Read model policy",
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

function snapshotRef(policyId, tracking = "quantity") {
  return { source: "policy", policyId, policyVersion: 1, tracking };
}

function quantitySubject(quantity = "5", physicalReferences = []) {
  return { kind: "quantity", sellableId: "sellable-1", quantity, physicalReferences };
}

function sourceFact(id) {
  return {
    producer: "billing",
    factKind: "product-delivery",
    factId: `fact-${id}`,
    sourceDocumentId: `doc-${id}`,
    sourceLineId: `line-${id}`,
  };
}

async function createPolicy(engine, id, overrides = {}, tracking = "quantity") {
  await engine.policies.createPolicy(policyInput({ id, ...overrides }));
  await engine.policies.createPolicySnapshot({ policyId: id, tracking });
}

async function registerManual(
  engine,
  { id, policyId, quantity = "5", startsAt, endsAt, physicalReferences = [] },
) {
  return engine.grants.registerManualGrant({
    id,
    direction: "issued",
    subject: quantitySubject(quantity, physicalReferences),
    counterpartyId: "cp-1",
    snapshot: snapshotRef(policyId),
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: `manual-${id}`,
    recordedAt: "2026-01-02T00:00:00.000Z",
    startsAt,
    endsAt,
  });
}

async function registerPending(engine, { id, policyId, quantity = "5" }) {
  return engine.grants.registerGrant({
    id,
    direction: "issued",
    subject: quantitySubject(quantity),
    counterpartyId: "cp-1",
    snapshot: snapshotRef(policyId),
    sourceFact: sourceFact(id),
    recordedAt: "2026-01-03T00:00:00.000Z",
  });
}

async function approvedClaim(
  engine,
  {
    id,
    grantId,
    quantity,
    line,
    openedAt = "2026-02-05T10:00:00.000Z",
    reviewAt = "2026-02-06T09:00:00.000Z",
    resolutionAt = "2026-02-07T10:00:00.000Z",
    approveAt = "2026-02-07T11:00:00.000Z",
  },
) {
  const opened = await engine.claims.openClaim({
    id,
    grantId,
    counterpartyId: "cp-1",
    quantity,
    description: `Claim ${id}`,
    actorId: "actor-open",
    openedAt,
    idempotencyKey: `open-${id}`,
  });
  await engine.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: reviewAt,
    idempotencyKey: `review-${id}`,
  });
  await engine.claims.reviseResolution({
    claimId: opened.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: `Resolution ${id}`,
    lines: [{ lineId: "1", ...line }],
    recordedAt: resolutionAt,
    idempotencyKey: `resolution-${id}`,
  });
  return engine.claims.approveClaim({
    claimId: opened.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: approveAt,
    idempotencyKey: `approve-${id}`,
  });
}

async function executeRepair(
  engine,
  { claimId, quantity, occurredAt, recordedAt, executionId, resourceId },
) {
  await engine.claims.startExecution({
    claimId,
    expectedVersion: 4,
    actorId: "actor-start",
    reason: "Inicio de ejecucion",
    at: "2026-02-18T10:00:00.000Z",
    idempotencyKey: `start-${claimId}`,
  });
  return engine.claims.confirmExecution({
    claimId,
    expectedVersion: 5,
    lineId: "1",
    quantity,
    occurredAt,
    recordedAt,
    reference: {
      source: "workorder",
      resourceType: "work-order",
      resourceId,
    },
    actorId: "actor-exec",
    executionId,
    idempotencyKey: `execute-${claimId}`,
  });
}

async function seedMainScenario(engine) {
  await createPolicy(engine, "p-manual", { startsOn: "manual" });
  await createPolicy(engine, "p-invoice", { startsOn: "invoice" });
  await createPolicy(engine, "p-unit", { startsOn: "invoice" }, "unit");
  await createPolicy(engine, "p-delivery", { startsOn: "delivery" });

  await registerPending(engine, { id: "g-pending", policyId: "p-delivery" });
  await registerManual(engine, {
    id: "g-active",
    policyId: "p-manual",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
    physicalReferences: [{ type: "serial", value: "SN-ACTIVE" }],
  });
  await registerManual(engine, {
    id: "g-expired",
    policyId: "p-manual",
    startsAt: "2025-12-01T00:00:00.000Z",
    endsAt: "2026-01-01T00:00:00.000Z",
  });
  await registerManual(engine, {
    id: "g-future",
    policyId: "p-manual",
    startsAt: "2026-06-01T00:00:00.000Z",
    endsAt: "2026-07-01T00:00:00.000Z",
  });
  await registerManual(engine, {
    id: "g-cancelled",
    policyId: "p-manual",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await engine.grants.cancelGrant({
    grantId: "g-cancelled",
    actorId: "actor-cancel",
    reason: "Anulacion de prueba",
    idempotencyKey: "cancel-g-cancelled",
    recordedAt: "2026-02-10T00:00:00.000Z",
  });
  await registerManual(engine, {
    id: "g-corrected",
    policyId: "p-manual",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await engine.grants.correctGrantDates({
    grantId: "g-corrected",
    startsAt: "2026-05-01T00:00:00.000Z",
    actorId: "actor-correct",
    reason: "Correccion de fechas",
    idempotencyKey: "correct-g-corrected",
    recordedAt: "2026-02-05T00:00:00.000Z",
  });

  await engine.grants.registerGrant({
    id: "g-invoice-slices",
    direction: "issued",
    subject: quantitySubject("10"),
    counterpartyId: "cp-1",
    snapshot: snapshotRef("p-invoice"),
    sourceFact: {
      producer: "billing",
      factKind: "invoice",
      factId: "fact-g-invoice-slices",
      sourceDocumentId: "doc-invoice-slices",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-04T00:00:00.000Z",
  });
  await engine.grants.activateFromInvoiceFact({
    grantId: "g-invoice-slices",
    factId: "slice-a",
    sourceDocumentId: "doc-invoice-a",
    sourceLineId: "line-a",
    occurredAt: "2026-02-01T00:00:00.000Z",
    recordedAt: "2026-02-01T01:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
    idempotencyKey: "invoice-slice-a",
  });
  await engine.grants.activateFromInvoiceFact({
    grantId: "g-invoice-slices",
    factId: "slice-b",
    sourceDocumentId: "doc-invoice-b",
    sourceLineId: "line-b",
    occurredAt: "2026-02-15T00:00:00.000Z",
    recordedAt: "2026-02-15T01:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "6" },
    idempotencyKey: "invoice-slice-b",
  });

  await engine.grants.registerGrant({
    id: "g-invoice-corrected",
    direction: "issued",
    subject: quantitySubject("7"),
    counterpartyId: "cp-1",
    snapshot: snapshotRef("p-invoice"),
    sourceFact: {
      producer: "billing",
      factKind: "invoice",
      factId: "fact-g-invoice-corrected",
      sourceDocumentId: "doc-invoice-corrected",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-05T00:00:00.000Z",
  });
  await engine.grants.activateFromInvoiceFact({
    grantId: "g-invoice-corrected",
    factId: "slice-c",
    sourceDocumentId: "doc-invoice-c",
    sourceLineId: "line-c",
    occurredAt: "2026-02-01T00:00:00.000Z",
    recordedAt: "2026-02-01T01:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "7" },
    idempotencyKey: "invoice-slice-c",
  });
  await engine.grants.correctGrantDates({
    grantId: "g-invoice-corrected",
    startsAt: "2026-05-01T00:00:00.000Z",
    actorId: "actor-correct",
    reason: "Correccion posterior al slice",
    idempotencyKey: "correct-g-invoice-corrected",
    recordedAt: "2026-02-10T00:00:00.000Z",
  });

  await engine.grants.registerGrant({
    id: "g-unit-invoice",
    direction: "issued",
    subject: {
      kind: "unit",
      sellableId: "sellable-1",
      unitId: "unit-1",
      physicalReferences: [{ type: "serial", value: "UNIT-SN" }],
    },
    counterpartyId: "cp-1",
    snapshot: snapshotRef("p-unit", "unit"),
    sourceFact: {
      producer: "billing",
      factKind: "invoice",
      factId: "fact-g-unit-invoice",
      sourceDocumentId: "doc-unit-invoice",
      sourceLineId: "line-1",
      unitId: "unit-1",
    },
    recordedAt: "2026-01-06T00:00:00.000Z",
  });
  await engine.grants.activateFromInvoiceFact({
    grantId: "g-unit-invoice",
    factId: "slice-unit",
    sourceDocumentId: "doc-unit-invoice",
    sourceLineId: "line-u",
    occurredAt: "2026-02-01T00:00:00.000Z",
    recordedAt: "2026-02-01T01:00:00.000Z",
    slice: { kind: "unit", sellableId: "sellable-1", unitId: "unit-1" },
    idempotencyKey: "invoice-slice-unit",
  });

  await registerManual(engine, {
    id: "g-terminated",
    policyId: "p-manual",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await approvedClaim(engine, {
    id: "c-terminated",
    grantId: "g-terminated",
    quantity: "5",
    line: { kind: "refund", quantity: "5", effect: "terminate", description: "Reembolso total" },
    openedAt: "2026-02-10T10:00:00.000Z",
    reviewAt: "2026-02-11T09:00:00.000Z",
    resolutionAt: "2026-02-12T10:00:00.000Z",
    approveAt: "2026-02-13T10:00:00.000Z",
  });
  await engine.claims.startExecution({
    claimId: "c-terminated",
    expectedVersion: 4,
    actorId: "actor-start",
    reason: "Inicio de terminacion",
    at: "2026-02-18T10:00:00.000Z",
    idempotencyKey: "start-c-terminated",
  });
  await engine.claims.confirmExecution({
    claimId: "c-terminated",
    expectedVersion: 5,
    lineId: "1",
    quantity: "5",
    occurredAt: "2026-02-20T00:00:00.000Z",
    recordedAt: "2026-02-20T01:00:00.000Z",
    reference: {
      source: "billing",
      resourceType: "refund-confirmation",
      resourceId: "refund-terminated",
    },
    actorId: "actor-exec",
    executionId: "exec-terminated",
    idempotencyKey: "execute-c-terminated",
  });

  await registerManual(engine, {
    id: "g-replaced",
    policyId: "p-manual",
    quantity: "1",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await approvedClaim(engine, {
    id: "c-replaced",
    grantId: "g-replaced",
    quantity: "1",
    line: { kind: "replacement", quantity: "1" },
    openedAt: "2026-02-10T10:00:00.000Z",
    reviewAt: "2026-02-11T09:00:00.000Z",
    resolutionAt: "2026-02-12T10:00:00.000Z",
    approveAt: "2026-02-13T10:00:00.000Z",
  });
  await engine.claims.confirmReplacement({
    claimId: "c-replaced",
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-02-20T00:00:00.000Z",
    recordedAt: "2026-02-20T01:00:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-main",
    },
    successorSubject: {
      kind: "quantity",
      sellableId: "sellable-1",
      quantity: "1",
      physicalReferences: [],
    },
    successorGrantId: "g-successor-1",
    executionId: "exec-replaced",
    transferId: "transfer-replaced",
    actorId: "actor-exec",
    idempotencyKey: "replace-main",
  });

  await registerManual(engine, {
    id: "g-reserved-active",
    policyId: "p-manual",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await approvedClaim(engine, {
    id: "c-reserved-active",
    grantId: "g-reserved-active",
    quantity: "1",
    line: { kind: "repair", quantity: "1" },
    approveAt: "2026-02-13T11:00:00.000Z",
  });

  await registerManual(engine, {
    id: "g-reserved-consumed",
    policyId: "p-manual",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await approvedClaim(engine, {
    id: "c-reserved-consumed",
    grantId: "g-reserved-consumed",
    quantity: "2",
    line: { kind: "repair", quantity: "2" },
    approveAt: "2026-02-13T11:00:00.000Z",
  });
  await executeRepair(engine, {
    claimId: "c-reserved-consumed",
    quantity: "2",
    occurredAt: "2026-02-20T00:00:00.000Z",
    recordedAt: "2026-02-20T01:00:00.000Z",
    executionId: "exec-reserved-consumed",
    resourceId: "wo-reserved-consumed",
  });

  await registerManual(engine, {
    id: "g-reserved-released",
    policyId: "p-manual",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await approvedClaim(engine, {
    id: "c-reserved-released",
    grantId: "g-reserved-released",
    quantity: "1",
    line: { kind: "repair", quantity: "1" },
    approveAt: "2026-02-13T11:00:00.000Z",
  });
  await engine.claims.cancelClaim({
    claimId: "c-reserved-released",
    expectedVersion: 4,
    actorId: "actor-cancel-claim",
    reason: "Cancelacion de reclamo aprobado",
    at: "2026-02-18T10:00:00.000Z",
    idempotencyKey: "cancel-c-reserved-released",
  });
}

async function collectPages(fetchPage, limit) {
  const pages = [];
  let cursor;
  for (;;) {
    const page = await fetchPage({ limit, ...(cursor !== undefined ? { cursor } : {}) });
    pages.push(page);
    if (page.nextCursor === undefined) return pages;
    cursor = page.nextCursor;
    if (pages.length > 25) throw new Error("cursor traversal did not terminate");
  }
}

async function assertSweepParity(memory, postgres) {
  for (const at of SWEEP_AT) {
    for (const status of STATUSES) {
      const label = `listGrants status=${status} at=${at}`;
      const memoryPages = await collectPages(
        (page) => memory.grants.listGrants({ status, at, page: { ...page, total: true } }),
        2,
      );
      const postgresPages = await collectPages(
        (page) => postgres.grants.listGrants({ status, at, page: { ...page, total: true } }),
        2,
      );
      assert.deepEqual(postgresPages, memoryPages, label);

      const coverLabel = `listCoverage status=${status} at=${at}`;
      const memoryCoverage = await collectPages(
        (page) => memory.grants.listCoverage({ status, at, page: { ...page, total: true } }),
        2,
      );
      const postgresCoverage = await collectPages(
        (page) => postgres.grants.listCoverage({ status, at, page: { ...page, total: true } }),
        2,
      );
      assert.deepEqual(postgresCoverage, memoryCoverage, coverLabel);
    }
  }

  const expiringCases = [
    {
      at: "2026-02-16T00:00:00.000Z",
      from: "2026-02-25T00:00:00.000Z",
      to: "2026-03-02T00:00:00.000Z",
    },
    {
      at: "2026-02-21T00:00:00.000Z",
      from: "2026-02-25T00:00:00.000Z",
      to: "2026-03-02T00:00:00.000Z",
    },
    {
      at: "2026-02-16T00:00:00.000Z",
      from: "2026-03-01T00:00:00.000Z",
      to: "2026-03-01T00:00:00.000Z",
    },
    {
      at: "2026-05-15T00:00:00.000Z",
      from: "2026-05-30T00:00:00.000Z",
      to: "2026-06-02T00:00:00.000Z",
    },
  ];
  for (const input of expiringCases) {
    const label = `listExpiringGrants ${JSON.stringify(input)}`;
    const memoryPages = await collectPages(
      (page) => memory.grants.listExpiringGrants({ ...input, page: { ...page, total: true } }),
      2,
    );
    const postgresPages = await collectPages(
      (page) => postgres.grants.listExpiringGrants({ ...input, page: { ...page, total: true } }),
      2,
    );
    assert.deepEqual(postgresPages, memoryPages, label);
  }

  const searchCases = [
    {
      label: "listGrants status+search",
      call: (engine) =>
        engine.grants.listGrants({
          status: "active",
          at: "2026-02-16T00:00:00.000Z",
          direction: "issued",
          counterpartyId: "cp-1",
          origin: "manual",
          sellableId: "sellable-1",
          physicalReference: { type: "serial", value: "SN-ACTIVE" },
          page: { limit: 5, total: true },
        }),
    },
    {
      label: "listCoverage status+sourceDocumentId",
      call: (engine) =>
        engine.grants.listCoverage({
          status: "active",
          at: "2026-02-16T00:00:00.000Z",
          sourceDocumentId: "doc-invoice-slices",
          page: { limit: 5, total: true },
        }),
    },
    {
      label: "listGrants status no total cursor",
      call: (engine) =>
        engine.grants.listGrants({
          status: "active",
          at: "2026-02-16T00:00:00.000Z",
          page: { limit: 1 },
        }),
    },
  ];
  for (const searchCase of searchCases) {
    const memoryPage = await searchCase.call(memory);
    const postgresPage = await searchCase.call(postgres);
    assert.deepEqual(postgresPage, memoryPage, searchCase.label);
  }
}

test("read models: PostgreSQL SQL status/vigencia pushdown matches memory across lifecycle facts", async () => {
  const scope = new CompanyScope("company-rm-pushdown", "scope-actor");
  const memoryStore = new InMemoryWarrantyPolicyStore(scope);
  const memory = createEngine(memoryStore, "rm-pushdown");
  await seedMainScenario(memory);
  for (const status of STATUSES) {
    const page = await memory.grants.listGrants({
      status,
      at: "2026-02-21T00:00:00.000Z",
      page: { limit: 1, total: true },
    });
    assert.ok(page.total > 0, `scenario must cover status ${status}`);
  }
  const activeReservation = await memory.grants.getCoverage({
    grantId: "g-reserved-active",
    at: "2026-02-21T00:00:00.000Z",
  });
  assert.equal(activeReservation.balance.reserved, "1");
  assert.equal(activeReservation.status, "active");
  const consumedReservation = await memory.grants.getCoverage({
    grantId: "g-reserved-consumed",
    at: "2026-02-21T00:00:00.000Z",
  });
  assert.equal(consumedReservation.balance.reserved, "0");
  const releasedReservation = await memory.grants.getCoverage({
    grantId: "g-reserved-released",
    at: "2026-02-21T00:00:00.000Z",
  });
  assert.equal(releasedReservation.balance.reserved, "0");

  await withDatabase(async (_admin, app) => {
    const pgStore = new PostgresWarrantyPolicyStore(app, scope);
    const postgres = createEngine(pgStore, "rm-pushdown");
    await seedMainScenario(postgres);
    await assertSweepParity(memory, postgres);
  });
});

test("read models: SQL pushdown matches memory for leap terms, historical states and delayed replacement", async () => {
  const scope = new CompanyScope("company-rm-edges", "scope-actor");
  const memoryStore = new InMemoryWarrantyPolicyStore(scope);
  const memory = createEngine(memoryStore, "rm-edges");
  await seedEdgeScenario(memory);
  const edgeBefore = await memory.grants.getCoverage({
    grantId: "e-historical-expired",
    at: "2026-02-05T00:00:00.000Z",
  });
  assert.equal(edgeBefore.status, "expired");
  const edgeAfter = await memory.grants.getCoverage({
    grantId: "e-historical-expired",
    at: "2026-02-15T00:00:00.000Z",
  });
  assert.equal(edgeAfter.status, "active");
  const leapActive = await memory.grants.getCoverage({
    grantId: "e-leap",
    at: "2029-02-28T11:59:59.999Z",
  });
  assert.equal(leapActive.status, "active");
  assert.equal(leapActive.endsAt, "2029-02-28T12:00:00.000Z");
  const leapExpired = await memory.grants.getCoverage({
    grantId: "e-leap",
    at: "2029-02-28T12:00:00.000Z",
  });
  assert.equal(leapExpired.status, "expired");
  const delayedPending = await memory.grants.getCoverage({
    grantId: "e-successor-delayed",
    at: "2026-03-15T12:00:00.000Z",
  });
  assert.equal(delayedPending.status, "pending");
  const delayedActive = await memory.grants.getCoverage({
    grantId: "e-successor-delayed",
    at: "2026-03-21T00:00:00.000Z",
  });
  assert.equal(delayedActive.status, "active");

  await withDatabase(async (_admin, app) => {
    const pgStore = new PostgresWarrantyPolicyStore(app, scope);
    const postgres = createEngine(pgStore, "rm-edges");
    await seedEdgeScenario(postgres);
    for (const at of [
      "2026-02-05T00:00:00.000Z",
      "2026-02-15T00:00:00.000Z",
      "2026-02-28T09:29:59.999Z",
      "2026-02-28T09:30:00.000Z",
      "2026-03-15T12:00:00.000Z",
      "2026-03-21T00:00:00.000Z",
      "2026-04-02T00:00:00.000Z",
      "2029-02-28T11:59:59.999Z",
      "2029-02-28T12:00:00.000Z",
    ]) {
      for (const status of STATUSES) {
        const memoryGrants = await collectPages(
          (page) => memory.grants.listGrants({ status, at, page: { ...page, total: true } }),
          2,
        );
        const postgresGrants = await collectPages(
          (page) => postgres.grants.listGrants({ status, at, page: { ...page, total: true } }),
          2,
        );
        assert.deepEqual(postgresGrants, memoryGrants, `edges listGrants ${status} at=${at}`);
        const memoryCoverage = await collectPages(
          (page) => memory.grants.listCoverage({ status, at, page: { ...page, total: true } }),
          2,
        );
        const postgresCoverage = await collectPages(
          (page) => postgres.grants.listCoverage({ status, at, page: { ...page, total: true } }),
          2,
        );
        assert.deepEqual(postgresCoverage, memoryCoverage, `edges listCoverage ${status} at=${at}`);
      }
    }
    for (const input of [
      {
        at: "2026-03-15T12:00:00.000Z",
        from: "2026-03-01T00:00:00.000Z",
        to: "2026-04-02T00:00:00.000Z",
      },
      {
        at: "2029-02-28T11:59:59.999Z",
        from: "2029-02-28T12:00:00.000Z",
        to: "2029-02-28T12:00:00.000Z",
      },
      {
        at: "2029-02-28T12:00:00.000Z",
        from: "2029-02-28T12:00:00.000Z",
        to: "2029-02-28T12:00:00.000Z",
      },
    ]) {
      const memoryPage = await memory.grants.listExpiringGrants({
        ...input,
        page: { limit: 3, total: true },
      });
      const postgresPage = await postgres.grants.listExpiringGrants({
        ...input,
        page: { limit: 3, total: true },
      });
      assert.deepEqual(postgresPage, memoryPage, `edges listExpiring ${JSON.stringify(input)}`);
    }
  });
});

async function terminateCoverage(
  engine,
  {
    claimId,
    grantId,
    quantity,
    openedAt = "2026-02-05T10:00:00.000Z",
    startAt = "2026-02-18T10:00:00.000Z",
    occurredAt,
    recordedAt,
    executionId,
    resourceId,
  },
) {
  await approvedClaim(engine, {
    id: claimId,
    grantId,
    quantity,
    line: { kind: "refund", quantity, effect: "terminate", description: `Refund ${claimId}` },
    openedAt,
    reviewAt: new Date(new Date(openedAt).getTime() + 3600000).toISOString(),
    resolutionAt: new Date(new Date(openedAt).getTime() + 7200000).toISOString(),
    approveAt: new Date(new Date(openedAt).getTime() + 10800000).toISOString(),
  });
  await engine.claims.startExecution({
    claimId,
    expectedVersion: 4,
    actorId: "actor-start",
    reason: "Inicio de terminacion",
    at: startAt,
    idempotencyKey: `start-${claimId}`,
  });
  await engine.claims.confirmExecution({
    claimId,
    expectedVersion: 5,
    lineId: "1",
    quantity,
    occurredAt,
    recordedAt,
    reference: {
      source: "billing",
      resourceType: "refund-confirmation",
      resourceId,
    },
    actorId: "actor-exec",
    executionId,
    idempotencyKey: `execute-${claimId}`,
  });
}

async function transferCoverage(
  engine,
  {
    claimId,
    grantId,
    quantity,
    openedAt = "2026-02-05T10:00:00.000Z",
    occurredAt,
    recordedAt,
    executionId,
    transferId,
    successorGrantId,
    resourceId,
  },
) {
  await approvedClaim(engine, {
    id: claimId,
    grantId,
    quantity,
    line: { kind: "replacement", quantity },
    openedAt,
    reviewAt: new Date(new Date(openedAt).getTime() + 3600000).toISOString(),
    resolutionAt: new Date(new Date(openedAt).getTime() + 7200000).toISOString(),
    approveAt: new Date(new Date(openedAt).getTime() + 10800000).toISOString(),
  });
  await engine.claims.confirmReplacement({
    claimId,
    expectedVersion: 4,
    lineId: "1",
    quantity,
    occurredAt,
    recordedAt,
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId,
    },
    successorSubject: {
      kind: "quantity",
      sellableId: "sellable-1",
      quantity,
      physicalReferences: [],
    },
    successorGrantId,
    executionId,
    transferId,
    actorId: "actor-exec",
    idempotencyKey: `replace-${claimId}`,
  });
}

async function seedRareScenario(engine) {
  await createPolicy(engine, "p-manual", { startsOn: "manual" });
  await createPolicy(engine, "p-delivery", { startsOn: "delivery" });

  await registerPending(engine, { id: "rare-pending", policyId: "p-delivery" });
  await registerManual(engine, {
    id: "rare-active",
    policyId: "p-manual",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await registerManual(engine, {
    id: "rare-expired",
    policyId: "p-manual",
    startsAt: "2025-12-01T00:00:00.000Z",
    endsAt: "2026-01-01T00:00:00.000Z",
  });

  await registerManual(engine, {
    id: "rare-cancel-past",
    policyId: "p-manual",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await engine.grants.cancelGrant({
    grantId: "rare-cancel-past",
    actorId: "actor-cancel",
    reason: "Anulacion pasada",
    idempotencyKey: "cancel-rare-cancel-past",
    recordedAt: "2026-02-10T00:00:00.000Z",
  });
  await registerManual(engine, {
    id: "rare-cancel-future",
    policyId: "p-manual",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await engine.grants.cancelGrant({
    grantId: "rare-cancel-future",
    actorId: "actor-cancel",
    reason: "Anulacion futura",
    idempotencyKey: "cancel-rare-cancel-future",
    recordedAt: "2026-03-10T00:00:00.000Z",
  });
  await engine.grants.importGrant({
    id: "rare-annulled",
    direction: "issued",
    subject: quantitySubject("1"),
    counterpartyId: "cp-1",
    snapshot: snapshotRef("p-manual"),
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-rare-annulled",
      sourceDocumentId: "doc-rare-annulled",
      sourceLineId: "line-1",
    },
    actorId: "actor-import",
    reason: "Importacion anulada",
    recordedAt: "2026-01-01T00:00:00.000Z",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
    historicalState: "annulled",
    historicalFactVerified: true,
  });
  await engine.grants.importGrant({
    id: "rare-historical-expired",
    direction: "issued",
    subject: quantitySubject("1"),
    counterpartyId: "cp-1",
    snapshot: snapshotRef("p-manual"),
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-rare-historical-expired",
      sourceDocumentId: "doc-rare-historical-expired",
      sourceLineId: "line-1",
    },
    actorId: "actor-import",
    reason: "Importacion vencida",
    recordedAt: "2026-01-01T00:00:00.000Z",
    historicalState: "expired",
    historicalFactVerified: true,
  });

  await registerManual(engine, {
    id: "rare-terminated-full",
    policyId: "p-manual",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await terminateCoverage(engine, {
    claimId: "c-rare-terminated-full",
    grantId: "rare-terminated-full",
    quantity: "5",
    occurredAt: "2026-02-20T00:00:00.000Z",
    recordedAt: "2026-02-20T01:00:00.000Z",
    executionId: "exec-rare-terminated-full",
    resourceId: "ff-rare-terminated-full",
  });

  await registerManual(engine, {
    id: "rare-terminated-recorded-future",
    policyId: "p-manual",
    quantity: "2",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await terminateCoverage(engine, {
    claimId: "c-rare-terminated-recorded-future",
    grantId: "rare-terminated-recorded-future",
    quantity: "2",
    startAt: "2026-03-01T00:00:00.000Z",
    occurredAt: "2026-02-10T00:00:00.000Z",
    recordedAt: "2026-03-01T00:00:00.000Z",
    executionId: "exec-rare-terminated-recorded-future",
    resourceId: "ff-rare-terminated-recorded-future",
  });

  await registerManual(engine, {
    id: "rare-terminated-partial",
    policyId: "p-manual",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await terminateCoverage(engine, {
    claimId: "c-rare-terminated-partial",
    grantId: "rare-terminated-partial",
    quantity: "2",
    occurredAt: "2026-02-20T00:00:00.000Z",
    recordedAt: "2026-02-20T01:00:00.000Z",
    executionId: "exec-rare-terminated-partial",
    resourceId: "ff-rare-terminated-partial",
  });

  await registerManual(engine, {
    id: "rare-terminated-reserved",
    policyId: "p-manual",
    quantity: "2",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await approvedClaim(engine, {
    id: "c-rare-reservation",
    grantId: "rare-terminated-reserved",
    quantity: "1",
    line: { kind: "repair", quantity: "1" },
  });
  await terminateCoverage(engine, {
    claimId: "c-rare-terminated-reserved",
    grantId: "rare-terminated-reserved",
    quantity: "1",
    openedAt: "2026-02-14T10:00:00.000Z",
    occurredAt: "2026-02-20T00:00:00.000Z",
    recordedAt: "2026-02-20T01:00:00.000Z",
    executionId: "exec-rare-terminated-reserved",
    resourceId: "ff-rare-terminated-reserved",
  });

  await registerManual(engine, {
    id: "rare-replaced-full",
    policyId: "p-manual",
    quantity: "2",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await transferCoverage(engine, {
    claimId: "c-rare-replaced-full",
    grantId: "rare-replaced-full",
    quantity: "2",
    occurredAt: "2026-02-20T00:00:00.000Z",
    recordedAt: "2026-02-20T01:00:00.000Z",
    executionId: "exec-rare-replaced-full",
    transferId: "transfer-rare-replaced-full",
    successorGrantId: "rare-replaced-full-successor",
    resourceId: "rd-rare-replaced-full",
  });

  await registerManual(engine, {
    id: "rare-replaced-partial",
    policyId: "p-manual",
    quantity: "2",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await transferCoverage(engine, {
    claimId: "c-rare-replaced-partial",
    grantId: "rare-replaced-partial",
    quantity: "1",
    occurredAt: "2026-02-20T00:00:00.000Z",
    recordedAt: "2026-02-20T01:00:00.000Z",
    executionId: "exec-rare-replaced-partial",
    transferId: "transfer-rare-replaced-partial",
    successorGrantId: "rare-replaced-partial-successor",
    resourceId: "rd-rare-replaced-partial",
  });

  await registerManual(engine, {
    id: "rare-replaced-with-terminate",
    policyId: "p-manual",
    quantity: "2",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
  });
  await transferCoverage(engine, {
    claimId: "c-rare-transfer-half",
    grantId: "rare-replaced-with-terminate",
    quantity: "1",
    occurredAt: "2026-02-10T00:00:00.000Z",
    recordedAt: "2026-02-10T01:00:00.000Z",
    executionId: "exec-rare-transfer-half",
    transferId: "transfer-rare-transfer-half",
    successorGrantId: "rare-replaced-with-terminate-successor",
    resourceId: "rd-rare-transfer-half",
  });
  await terminateCoverage(engine, {
    claimId: "c-rare-terminate-half",
    grantId: "rare-replaced-with-terminate",
    quantity: "1",
    openedAt: "2026-02-12T10:00:00.000Z",
    startAt: "2026-02-14T10:00:00.000Z",
    occurredAt: "2026-02-15T00:00:00.000Z",
    recordedAt: "2026-02-15T01:00:00.000Z",
    executionId: "exec-rare-terminate-half",
    resourceId: "ff-rare-terminate-half",
  });
}

test("read models: rare status prefilters preserve exact semantics across lifecycle facts", async () => {
  const scope = new CompanyScope("company-rm-rare", "scope-actor");
  const memoryStore = new InMemoryWarrantyPolicyStore(scope);
  const memory = createEngine(memoryStore, "rm-rare");
  await seedRareScenario(memory);

  const atExecuted = "2026-02-21T00:00:00.000Z";
  for (const status of ["cancelled", "terminated", "replaced"]) {
    const page = await memory.grants.listCoverage({
      status,
      at: atExecuted,
      page: { limit: 1, total: true },
    });
    assert.ok(page.total > 0, `rare scenario must cover status ${status}`);
  }
  const beforeEffective = await memory.grants.listCoverage({
    status: "replaced",
    at: "2026-02-15T00:00:00.000Z",
    page: { limit: 5, total: true },
  });
  assert.equal(beforeEffective.total, 0);
  const terminatedBeforeEffective = await memory.grants.listGrants({
    status: "terminated",
    at: "2026-02-15T00:00:00.000Z",
    page: { limit: 5, total: true },
  });
  assert.equal(terminatedBeforeEffective.total, 0);

  await withDatabase(async (_admin, app) => {
    const pgStore = new PostgresWarrantyPolicyStore(app, scope);
    const postgres = createEngine(pgStore, "rm-rare");
    await seedRareScenario(postgres);
    for (const at of [
      "2026-02-05T00:00:00.000Z",
      "2026-02-15T00:00:00.000Z",
      atExecuted,
      "2026-03-02T00:00:00.000Z",
      "2026-03-15T00:00:00.000Z",
      "2026-04-01T00:00:00.000Z",
    ]) {
      for (const status of STATUSES) {
        const memoryGrants = await collectPages(
          (page) => memory.grants.listGrants({ status, at, page: { ...page, total: true } }),
          2,
        );
        const postgresGrants = await collectPages(
          (page) => postgres.grants.listGrants({ status, at, page: { ...page, total: true } }),
          2,
        );
        assert.deepEqual(postgresGrants, memoryGrants, `rare listGrants ${status} at=${at}`);
        const memoryCoverage = await collectPages(
          (page) => memory.grants.listCoverage({ status, at, page: { ...page, total: true } }),
          2,
        );
        const postgresCoverage = await collectPages(
          (page) => postgres.grants.listCoverage({ status, at, page: { ...page, total: true } }),
          2,
        );
        assert.deepEqual(postgresCoverage, memoryCoverage, `rare listCoverage ${status} at=${at}`);
      }
    }

    const filterCases = [
      {
        status: "terminated",
        at: atExecuted,
        counterpartyId: "cp-1",
        page: { limit: 2, total: true },
      },
      { status: "replaced", at: atExecuted, page: { limit: 1, total: false } },
      { status: "cancelled", at: "2026-03-15T00:00:00.000Z", page: { limit: 1, total: true } },
      { status: "replaced", at: "2026-04-01T00:00:00.000Z", page: { limit: 5, total: true } },
    ];
    for (const input of filterCases) {
      const memoryPage = await memory.grants.listCoverage(input);
      const postgresPage = await postgres.grants.listCoverage(input);
      assert.deepEqual(postgresPage, memoryPage, `rare filter ${JSON.stringify(input)}`);
    }
  });
});

async function seedEdgeScenario(engine) {
  await createPolicy(engine, "p-activation", { startsOn: "activation" });
  await createPolicy(engine, "p-year", { startsOn: "invoice", term: { length: 1, unit: "year" } });
  await createPolicy(engine, "p-manual", { startsOn: "manual" });

  await engine.grants.registerGrant({
    id: "e-clamp",
    direction: "issued",
    subject: quantitySubject("3"),
    counterpartyId: "cp-1",
    snapshot: snapshotRef("p-activation"),
    sourceFact: sourceFact("e-clamp"),
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  await engine.grants.activateGrant({
    grantId: "e-clamp",
    startsAt: "2026-01-31T09:30:00.000Z",
    trigger: "activation",
    actorId: "actor-activate",
    reason: "Activacion con clamp",
    idempotencyKey: "activate-e-clamp",
    recordedAt: "2026-01-30T00:00:00.000Z",
  });

  await engine.grants.registerGrant({
    id: "e-leap",
    direction: "issued",
    subject: quantitySubject("2"),
    counterpartyId: "cp-1",
    snapshot: snapshotRef("p-year"),
    sourceFact: sourceFact("e-leap"),
    recordedAt: "2028-02-20T00:00:00.000Z",
  });
  await engine.grants.activateFromInvoiceFact({
    grantId: "e-leap",
    factId: "slice-leap",
    sourceDocumentId: "doc-leap",
    sourceLineId: "line-leap",
    occurredAt: "2028-02-29T12:00:00.000Z",
    recordedAt: "2028-02-29T13:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "2" },
    idempotencyKey: "activate-e-leap",
  });

  await engine.grants.importGrant({
    id: "e-historical-expired",
    direction: "issued",
    subject: quantitySubject("4"),
    counterpartyId: "cp-1",
    snapshot: snapshotRef("p-manual"),
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-e-historical-expired",
      sourceDocumentId: "doc-e-historical-expired",
      sourceLineId: "line-1",
    },
    actorId: "actor-import",
    reason: "Importacion historica vencida",
    recordedAt: "2026-01-01T00:00:00.000Z",
    historicalState: "expired",
    historicalFactVerified: true,
  });
  await engine.grants.correctGrantDates({
    grantId: "e-historical-expired",
    startsAt: "2026-02-01T00:00:00.000Z",
    actorId: "actor-correct",
    reason: "Correccion de historica vencida",
    idempotencyKey: "correct-e-historical-expired",
    recordedAt: "2026-02-10T00:00:00.000Z",
  });

  await engine.grants.importGrant({
    id: "e-historical-annulled",
    direction: "issued",
    subject: quantitySubject("1"),
    counterpartyId: "cp-1",
    snapshot: snapshotRef("p-manual"),
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-e-historical-annulled",
      sourceDocumentId: "doc-e-historical-annulled",
      sourceLineId: "line-1",
    },
    actorId: "actor-import",
    reason: "Importacion historica anulada",
    recordedAt: "2026-01-01T00:00:00.000Z",
    startsAt: "2026-02-01T00:00:00.000Z",
    endsAt: "2026-03-01T00:00:00.000Z",
    historicalState: "annulled",
    historicalFactVerified: true,
  });

  await registerManual(engine, {
    id: "e-replaced-delayed",
    policyId: "p-manual",
    quantity: "1",
    startsAt: "2026-03-01T00:00:00.000Z",
    endsAt: "2026-04-01T00:00:00.000Z",
  });
  await approvedClaim(engine, {
    id: "c-edge-replacement",
    grantId: "e-replaced-delayed",
    quantity: "1",
    line: { kind: "replacement", quantity: "1" },
    openedAt: "2026-03-10T10:00:00.000Z",
    reviewAt: "2026-03-11T09:00:00.000Z",
    resolutionAt: "2026-03-12T10:00:00.000Z",
    approveAt: "2026-03-13T10:00:00.000Z",
  });
  await engine.claims.confirmReplacement({
    claimId: "c-edge-replacement",
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-03-10T00:00:00.000Z",
    recordedAt: "2026-03-20T00:00:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-edge-delayed",
    },
    successorSubject: {
      kind: "quantity",
      sellableId: "sellable-1",
      quantity: "1",
      physicalReferences: [],
    },
    successorGrantId: "e-successor-delayed",
    executionId: "exec-edge-replacement",
    transferId: "transfer-edge-replacement",
    actorId: "actor-exec",
    idempotencyKey: "replace-edge-delayed",
  });
}
