import test from "node:test";
import assert from "node:assert/strict";
import { CompanyScope, createWarrantyEngine } from "../../dist/index.js";
import { InMemoryWarrantyPolicyStore } from "../../dist/internal.js";

function createIds(prefix = "id") {
  let next = 0;
  return {
    newId() {
      next += 1;
      return `${prefix}-${next}`;
    },
  };
}

function fixedClock(iso = "2026-03-10T10:00:00.000Z") {
  const instant = new Date(iso);
  return { now: () => new Date(instant.getTime()) };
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

function quantitySubject() {
  return {
    kind: "quantity",
    sellableId: "sellable-1",
    quantity: "5",
    physicalReferences: [{ type: "serial", value: "SN-read" }],
  };
}

function wrapStore(baseStore, overrides = {}) {
  return {
    get scope() {
      return baseStore.scope;
    },
    policies: baseStore.policies,
    assignments: baseStore.assignments,
    snapshots: baseStore.snapshots,
    grants: baseStore.grants,
    claims: baseStore.claims,
    lifecycle: baseStore.lifecycle,
    idempotency: baseStore.idempotency,
    inbox: baseStore.inbox,
    outbox: baseStore.outbox,
    readModels: baseStore.readModels,
    run: (scope, work) => baseStore.run(scope, work),
    ...overrides,
  };
}

function createEngine(store, prefix = "read") {
  return createWarrantyEngine({
    store,
    clock: fixedClock(),
    idGenerator: createIds(prefix),
  });
}

async function seed(engine) {
  await engine.policies.createPolicy(policyInput({ id: "policy-read", name: "Policy read" }));
  await engine.policies.createPolicySnapshot({ policyId: "policy-read", tracking: "quantity" });
  await engine.assignments.assignPolicy({ policyId: "policy-read", sellableId: "sellable-1" });
  await engine.grants.registerManualGrant({
    id: "grant-read",
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "cp-1",
    snapshot: snapshotRef("policy-read"),
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: "manual-grant-read",
    recordedAt: "2026-01-01T00:00:00.000Z",
    startsAt: "2026-03-01T00:00:00.000Z",
  });
  await engine.claims.openClaim({
    id: "claim-read",
    grantId: "grant-read",
    counterpartyId: "cp-1",
    quantity: "1",
    description: "Claim read",
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    idempotencyKey: "open-claim-read",
  });
}

function readCases(engine) {
  const at = "2026-03-10T10:00:00.000Z";
  return [
    ["policies.getPolicy", () => engine.policies.getPolicy("policy-read")],
    ["policies.listPolicies", () => engine.policies.listPolicies()],
    [
      "policies.getApplicablePolicies",
      () =>
        engine.policies.getApplicablePolicies({
          direction: "issued",
          sellableId: "sellable-1",
        }),
    ],
    [
      "policies.getPolicySnapshot",
      () =>
        engine.policies.getPolicySnapshot({
          policyId: "policy-read",
          policyVersion: 1,
          tracking: "quantity",
        }),
    ],
    ["grants.getGrant", () => engine.grants.getGrant("grant-read")],
    ["grants.getCoverage", () => engine.grants.getCoverage({ grantId: "grant-read", at })],
    ["grants.listGrants", () => engine.grants.listGrants()],
    ["grants.listCoverage", () => engine.grants.listCoverage({ at })],
    [
      "grants.listExpiringGrants",
      () =>
        engine.grants.listExpiringGrants({
          from: "2026-03-15T00:00:00.000Z",
          to: "2026-04-15T00:00:00.000Z",
          at,
        }),
    ],
    ["grants.findGrantsByUnit", () => engine.grants.findGrantsByUnit("unit-missing")],
    [
      "grants.findGrantsByPhysicalReference",
      () => engine.grants.findGrantsByPhysicalReference("serial", "SN-read"),
    ],
    ["claims.getClaim", () => engine.claims.getClaim("claim-read")],
    ["claims.listClaims", () => engine.claims.listClaims()],
    ["claims.getResolution", () => engine.claims.getResolution("claim-read")],
    ["claims.listResolutionRevisions", () => engine.claims.listResolutionRevisions("claim-read")],
    ["claims.getClaimExecutions", () => engine.claims.getClaimExecutions("claim-read")],
    ["claims.getCoverageTransfer", () => engine.claims.getCoverageTransfer("transfer-missing")],
    [
      "claims.listCoverageTransfersByGrant",
      () => engine.claims.listCoverageTransfersByGrant("grant-read"),
    ],
    ["claims.listTransfersByGrant", () => engine.claims.listTransfersByGrant("grant-read")],
    ["claims.getCoverageTransfers", () => engine.claims.getCoverageTransfers("grant-read")],
    [
      "claims.listCoverageTransfersByClaim",
      () => engine.claims.listCoverageTransfersByClaim("claim-read"),
    ],
    ["claims.listTransfersByClaim", () => engine.claims.listTransfersByClaim("claim-read")],
    ["claims.getClaimHistory", () => engine.claims.getClaimHistory("claim-read")],
    [
      "claims.getReplacementHistory(grantId)",
      () => engine.claims.getReplacementHistory({ grantId: "grant-read" }),
    ],
    [
      "claims.getReplacementHistory(claimId)",
      () => engine.claims.getReplacementHistory({ claimId: "claim-read" }),
    ],
  ];
}

test("read consistency: facade reads use store.withReadSnapshot and commands stay outside it", async () => {
  const scope = new CompanyScope("company-read-memory", "actor-1");
  const baseStore = new InMemoryWarrantyPolicyStore(scope);
  let snapshots = 0;
  const store = wrapStore(baseStore, {
    withReadSnapshot: async (work) => {
      snapshots += 1;
      return baseStore.withReadSnapshot(work);
    },
  });
  const engine = createEngine(store);
  await seed(engine);
  assert.equal(snapshots, 0, "commands must not open a read snapshot");

  for (const [name, read] of readCases(engine)) {
    const before = snapshots;
    await read();
    assert.ok(snapshots > before, `${name} must run inside withReadSnapshot`);
  }

  const snapshotsAfterReads = snapshots;
  await engine.policies.revisePolicy({
    policyId: "policy-read",
    expectedVersion: 1,
    name: "Policy read revised",
  });
  await engine.assignments.assignPolicy({ policyId: "policy-read", sellableId: "sellable-2" });
  await engine.grants.registerManualGrant({
    id: "grant-read-2",
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "cp-1",
    snapshot: snapshotRef("policy-read"),
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: "manual-grant-read-2",
    recordedAt: "2026-01-02T00:00:00.000Z",
    startsAt: "2026-03-01T00:00:00.000Z",
  });
  assert.equal(snapshots, snapshotsAfterReads, "commands must not open a read snapshot");
});

test("read consistency: compatibility stores without withReadSnapshot keep working", async () => {
  const scope = new CompanyScope("company-read-compat", "actor-1");
  const baseStore = new InMemoryWarrantyPolicyStore(scope);
  const store = wrapStore(baseStore);
  const engine = createEngine(store);
  await seed(engine);
  assert.equal((await engine.policies.getPolicy("policy-read")).id, "policy-read");
  assert.equal((await engine.grants.listGrants()).items.length, 1);
  assert.equal((await engine.claims.getClaimHistory("claim-read")).claimId, "claim-read");
});

test("read consistency: memory read snapshots serialize with writes and nested reads join", async () => {
  const scope = new CompanyScope("company-read-serial", "actor-1");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const engine = createEngine(store, "serial");
  await seed(engine);

  let releaseRead = () => {};
  const readGate = new Promise((resolve) => {
    releaseRead = resolve;
  });
  let startedRead = () => {};
  const readStarted = new Promise((resolve) => {
    startedRead = resolve;
  });

  let writeDone = false;
  const readResult = store.withReadSnapshot(async () => {
    const before = await engine.policies.listPolicies();
    startedRead();
    await readGate;
    const after = await engine.policies.listPolicies();
    const nested = await store.withReadSnapshot(() => engine.grants.listGrants());
    return { before, after, nested };
  });
  await readStarted;

  const writePromise = engine.policies
    .createPolicy(policyInput({ id: "policy-during-read" }))
    .then(() => {
      writeDone = true;
      return undefined;
    });
  assert.equal(writeDone, false, "a write must wait for the active read snapshot");

  releaseRead();
  const snapshot = await readResult;
  await writePromise;
  assert.deepEqual(snapshot.after, snapshot.before);
  assert.equal(
    snapshot.before.items.some((policy) => policy.id === "policy-during-read"),
    false,
  );
  assert.equal(snapshot.nested.items.length, 1);

  const fresh = await engine.policies.listPolicies();
  assert.equal(
    fresh.items.some((policy) => policy.id === "policy-during-read"),
    true,
  );

  const insideWrite = await store.run(scope, () => engine.grants.listGrants());
  assert.equal(insideWrite.items.length, 1);
});
