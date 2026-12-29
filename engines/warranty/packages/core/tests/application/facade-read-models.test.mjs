import test from "node:test";
import assert from "node:assert/strict";
import { CompanyScope, InMemoryWarrantyPolicyStore } from "../../dist/internal.js";
import {
  GrantApplicationError,
  PAGE_DEFAULT_LIMIT,
  PAGE_MAX_LIMIT,
  PaginationError,
  createWarrantyEngine,
} from "../../dist/index.js";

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

function setup(companyId = "company-a") {
  const scope = new CompanyScope(companyId, "scope-actor");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const engine = createWarrantyEngine({
    store,
    clock: fixedClock(),
    idGenerator: createIds(),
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

function quantitySubject(overrides = {}) {
  return { kind: "quantity", sellableId: "sellable-1", quantity: "5", ...overrides };
}

async function registerGrant(
  engine,
  { id, recordedAt = "2026-01-01T00:00:00.000Z", ...overrides },
) {
  return engine.grants.registerManualGrant({
    id,
    direction: "issued",
    subject: quantitySubject({ physicalReferences: [{ type: "serial", value: "SN-1" }] }),
    counterpartyId: "cp-1",
    snapshot: snapshotRef("policy-a"),
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: `manual-${id}`,
    recordedAt,
    startsAt: "2026-03-01T00:00:00.000Z",
    ...overrides,
  });
}

async function seedReadModels(engine) {
  for (const id of ["policy-b", "policy-a", "policy-\uE000", "policy-😀"]) {
    await engine.policies.createPolicy(policyInput({ id, name: `Policy ${id}` }));
    await engine.policies.createPolicySnapshot({ policyId: id, tracking: "quantity" });
  }
  await engine.assignments.assignPolicy({ policyId: "policy-a", sellableId: "sellable-1" });
  await engine.assignments.assignPolicy({
    policyId: "policy-b",
    sellableId: "sellable-1",
    counterpartyId: "cp-1",
  });
  await engine.assignments.assignPolicy({
    policyId: "policy-\uE000",
    sellableId: "sellable-1",
    counterpartyId: "cp-2",
  });
  await engine.assignments.assignPolicy({ policyId: "policy-😀", sellableId: "sellable-1" });

  for (const id of ["grant-b", "grant-a", "grant-\uE000", "grant-😀"]) {
    await registerGrant(engine, {
      id,
      counterpartyId: id === "grant-b" || id === "grant-a" ? "cp-1" : "cp-2",
    });
  }
  await engine.grants.registerGrant({
    id: "grant-source",
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "cp-1",
    snapshot: snapshotRef("policy-a"),
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-source",
      sourceDocumentId: "doc-source",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-02T00:00:00.000Z",
    startsAt: "2026-03-01T00:00:00.000Z",
  });

  const claims = [
    ["claim-b", "grant-b", "2026-03-10T10:00:00.000Z"],
    ["claim-a", "grant-a", "2026-03-10T10:00:00.000Z"],
    ["claim-\uE000", "grant-b", "2026-03-10T10:00:00.000Z"],
  ];
  let firstClaimId;
  for (const [id, grantId, openedAt] of claims) {
    await engine.claims.openClaim({
      id,
      grantId,
      counterpartyId: "cp-1",
      quantity: "1",
      description: `Claim ${id}`,
      actorId: "actor-open",
      openedAt,
      idempotencyKey: `open-${id}`,
      ...(id === "claim-a" && firstClaimId !== undefined ? { relatedClaimId: firstClaimId } : {}),
    });
    firstClaimId ??= id;
  }
}

function assertNoCompanyId(value, label) {
  assert.equal(typeof value, "object", label);
  assert.equal(value === null, false, label);
  assert.equal("companyId" in value, false, `${label} must not expose companyId`);
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "object" && item !== null) {
        assertNoCompanyId(item, label);
      }
    }
    return;
  }
  for (const nested of Object.values(value)) {
    if (typeof nested === "object" && nested !== null) {
      assertNoCompanyId(nested, label);
    }
  }
}

async function collectPages(fetchPage, limit) {
  const items = [];
  let cursor;
  let pages = 0;
  for (;;) {
    const page = await fetchPage({ limit, ...(cursor !== undefined ? { cursor } : {}) });
    items.push(...page.items);
    pages += 1;
    if (page.nextCursor === undefined) {
      break;
    }
    cursor = page.nextCursor;
    assert.ok(pages < 20, "cursor traversal did not terminate");
  }
  return { items, pages };
}

test("facade validates explicit dependencies and exposes scoped groups", () => {
  assert.equal(PAGE_DEFAULT_LIMIT, 50);
  assert.equal(PAGE_MAX_LIMIT, 100);
  assert.throws(() => createWarrantyEngine(null), TypeError);
  assert.throws(
    () => createWarrantyEngine({ store: null, clock: fixedClock(), idGenerator: createIds() }),
    TypeError,
  );
  const scope = new CompanyScope("company-a", "actor-1");
  const store = new InMemoryWarrantyPolicyStore(scope);
  assert.throws(
    () => createWarrantyEngine({ store, clock: null, idGenerator: createIds() }),
    TypeError,
  );
  assert.throws(
    () => createWarrantyEngine({ store, clock: fixedClock(), idGenerator: null }),
    TypeError,
  );
  const engine = createWarrantyEngine({ store, clock: fixedClock(), idGenerator: createIds() });
  assert.equal(typeof engine.policies.createPolicy, "function");
  assert.equal(typeof engine.assignments.assignPolicy, "function");
  assert.equal(typeof engine.grants.registerGrant, "function");
  assert.equal(typeof engine.claims.openClaim, "function");
  assert.equal(typeof engine.facts.consumeBillingFact, "function");
});

test("facade list policies and applicable policies use cursor pages with bytewise order", async () => {
  const { engine } = setup();
  await seedReadModels(engine);

  const all = await engine.policies.listPolicies({ page: { limit: 2, total: true } });
  assert.equal(all.total, 4);
  assert.equal(all.items.length, 2);
  assert.equal(typeof all.nextCursor, "string");

  const walked = await collectPages((page) => engine.policies.listPolicies({ page }), 2);
  const expectedOrder = ["policy-a", "policy-b", "policy-\uE000", "policy-😀"];
  assert.deepEqual(
    walked.items.map((item) => item.id),
    [...expectedOrder].toSorted((left, right) =>
      Buffer.compare(Buffer.from(left), Buffer.from(right)),
    ),
  );
  assert.equal(new Set(walked.items.map((item) => item.id)).size, 4);
  assert.equal(walked.pages, 2);
  for (const item of walked.items) {
    assertNoCompanyId(item, "policy dto");
  }

  const fromSecond = await engine.policies.listPolicies({
    page: { limit: 2, cursor: all.nextCursor },
  });
  assert.equal(fromSecond.nextCursor, undefined);
  assert.equal(fromSecond.items.length, 2);
  assert.equal("total" in fromSecond, false);

  const applicable = await engine.policies.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
    counterpartyId: "cp-1",
    page: { limit: 1, total: true },
  });
  assert.equal(applicable.total, 3);
  assert.equal(applicable.items.length, 1);
  assert.equal(applicable.items[0].policy.id, "policy-a");
  const applicableRest = await engine.policies.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
    counterpartyId: "cp-1",
    page: { limit: 10, cursor: applicable.nextCursor },
  });
  const applicableIds = [
    ...applicable.items.map((item) => item.policy.id),
    ...applicableRest.items.map((item) => item.policy.id),
  ].toSorted((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
  assert.deepEqual(applicableIds, ["policy-a", "policy-b", "policy-😀"]);
  const pB = [...applicable.items, ...applicableRest.items].find(
    (item) => item.policy.id === "policy-b",
  );
  assert.deepEqual(
    pB.assignments.map((assignment) => assignment.specificity),
    ["counterparty"],
  );
  assertNoCompanyId(applicable.items[0], "applicable policy dto");

  const generalOnly = await engine.policies.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
  });
  assert.deepEqual(
    generalOnly.items
      .map((item) => item.policy.id)
      .toSorted((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right))),
    ["policy-a", "policy-😀"],
  );
});

test("facade grants, coverage and expiring read models paginate with filters and total opt-in", async () => {
  const { engine } = setup();
  await seedReadModels(engine);

  const listed = await engine.grants.listGrants({
    direction: "issued",
    sellableId: "sellable-1",
    counterpartyId: "cp-1",
    physicalReference: { type: "serial", value: "SN-1" },
    page: { limit: 2, total: true },
  });
  assert.equal(listed.total, 2);
  assert.equal(listed.items.length, 2);
  const walked = await collectPages(
    (page) => engine.grants.listGrants({ counterpartyId: "cp-1", page }),
    2,
  );
  assert.equal(walked.items.length, 3);
  assert.equal(new Set(walked.items.map((item) => item.id)).size, 3);
  assert.deepEqual(
    walked.items.map((item) => item.id).slice(0, 4),
    walked.items.map((item) => item.id),
  );
  assertNoCompanyId(walked.items[0], "grant dto");

  const byDocument = await engine.grants.listGrants({
    sourceDocumentId: "doc-source",
    page: { limit: 10 },
  });
  assert.deepEqual(
    byDocument.items.map((item) => item.id),
    ["grant-source"],
  );

  const activeAt = "2026-03-10T10:00:00.000Z";
  const coverage = await engine.grants.listCoverage({
    at: activeAt,
    status: "active",
    counterpartyId: "cp-1",
    page: { limit: 2, total: true },
  });
  assert.equal(coverage.total, 3);
  assert.equal(coverage.items.length, 2);
  assert.equal(
    coverage.items.every((item) => item.status === "active"),
    true,
  );
  assertNoCompanyId(coverage.items[0], "coverage dto");
  const coverageWalked = await collectPages(
    (page) =>
      engine.grants.listCoverage({
        at: activeAt,
        status: "active",
        counterpartyId: "cp-1",
        page,
      }),
    1,
  );
  assert.equal(coverageWalked.items.length, 3);
  assert.equal(coverageWalked.pages, 3);

  const expired = await engine.grants.listCoverage({
    at: "2026-05-01T00:00:00.000Z",
    status: "expired",
    counterpartyId: "cp-1",
    page: { limit: 1 },
  });
  assert.equal(expired.items.length, 1);
  assert.equal(expired.items[0].status, "expired");

  const expiring = await engine.grants.listExpiringGrants({
    from: "2026-03-15T00:00:00.000Z",
    to: "2026-04-15T00:00:00.000Z",
    at: activeAt,
    counterpartyId: "cp-1",
    page: { limit: 2, total: true },
  });
  assert.equal(expiring.total, 3);
  assert.equal(expiring.items.length, 2);
  assertNoCompanyId(expiring.items[0], "expiring dto");
  const expiringWalked = await collectPages(
    (page) =>
      engine.grants.listExpiringGrants({
        from: "2026-03-15T00:00:00.000Z",
        to: "2026-04-15T00:00:00.000Z",
        at: activeAt,
        counterpartyId: "cp-1",
        page,
      }),
    2,
  );
  assert.equal(expiringWalked.items.length, 3);

  const byUnit = await engine.grants.findGrantsByUnit("unit-missing");
  assert.deepEqual(byUnit, []);
  const byRef = await engine.grants.findGrantsByPhysicalReference("serial", "SN-1");
  assert.equal(byRef.length, 4);
});

test("facade claims read model paginates stable order and total, and validates replacement history input", async () => {
  const { engine } = setup();
  await seedReadModels(engine);

  const claims = await engine.claims.listClaims({
    status: "open",
    openedAtFrom: "2026-03-10T10:00:00.000Z",
    openedAtTo: "2026-03-10T10:00:00.000Z",
    page: { limit: 2, total: true },
  });
  assert.equal(claims.total, 3);
  assert.equal(claims.items.length, 2);
  assertNoCompanyId(claims.items[0], "claim dto");
  const walked = await collectPages((page) => engine.claims.listClaims({ page }), 2);
  assert.deepEqual(
    walked.items.map((item) => item.id),
    ["claim-a", "claim-b", "claim-\uE000"],
  );
  assert.equal(walked.pages, 2);

  const related = await engine.claims.listClaims({
    relatedClaimId: "claim-b",
    page: { limit: 10 },
  });
  assert.deepEqual(
    related.items.map((item) => item.id),
    ["claim-a"],
  );

  const history = await engine.claims.getClaimHistory("claim-a");
  assert.equal(history.claimId, "claim-a");
  assert.equal((await engine.claims.getReplacementHistory({ grantId: "grant-a" })).length, 0);
  assert.equal((await engine.claims.getReplacementHistory({ claimId: "claim-a" })).length, 0);
  await assert.rejects(
    () => engine.claims.getReplacementHistory({ grantId: "grant-a", claimId: "claim-a" }),
    (error) => error.name === "InvalidClaimQueryError",
  );
  await assert.rejects(
    () => engine.claims.getReplacementHistory({}),
    (error) => error.name === "InvalidClaimQueryError",
  );
});

test("cursor pagination rejects tampering, mismatch and invalid limits without changing state", async () => {
  const { engine } = setup();
  await seedReadModels(engine);
  const before = await engine.policies.listPolicies({ page: { limit: 10 } });
  assert.equal(before.items.length, 4);

  const first = await engine.policies.listPolicies({ page: { limit: 1 } });
  assert.equal(typeof first.nextCursor, "string");
  const tampered = `${first.nextCursor.slice(0, -1)}${first.nextCursor.endsWith("A") ? "B" : "A"}`;
  for (const run of [
    () => engine.policies.listPolicies({ page: { cursor: tampered } }),
    () => engine.grants.listGrants({ page: { cursor: first.nextCursor } }),
    () =>
      engine.policies.listPolicies({ direction: "received", page: { cursor: first.nextCursor } }),
    () => engine.policies.listPolicies({ page: { cursor: "not-a-cursor" } }),
    () => engine.policies.listPolicies({ page: { cursor: "" } }),
  ]) {
    await assert.rejects(
      run,
      (error) => error instanceof PaginationError && error.name === "InvalidPageCursorError",
    );
  }
  for (const limit of [0, -1, 1.5, PAGE_MAX_LIMIT + 1]) {
    await assert.rejects(
      () => engine.policies.listPolicies({ page: { limit } }),
      (error) => error instanceof PaginationError && error.name === "InvalidPageLimitError",
    );
  }
  await assert.rejects(
    () => engine.policies.listPolicies({ page: { total: "yes" } }),
    (error) => error instanceof PaginationError && error.name === "InvalidPageRequestError",
  );
  await assert.rejects(
    () => engine.policies.listPolicies({ page: [] }),
    (error) => error instanceof PaginationError && error.name === "InvalidPageRequestError",
  );

  const after = await engine.policies.listPolicies({ page: { limit: 10 } });
  assert.deepEqual(
    after.items.map((item) => item.id),
    before.items.map((item) => item.id),
  );
});

test("listExpiringGrants requires an explicit at instant and rejects missing at without changing state", async () => {
  const { engine } = setup();
  await seedReadModels(engine);
  const at = "2026-03-10T10:00:00.000Z";
  const window = {
    from: "2026-03-15T00:00:00.000Z",
    to: "2026-04-15T00:00:00.000Z",
    counterpartyId: "cp-1",
  };
  const snapshot = async () => ({
    policies: await engine.policies.listPolicies({ page: { limit: 10 } }),
    grants: await engine.grants.listGrants({ page: { limit: 10 } }),
    coverage: await engine.grants.listCoverage({ at, page: { limit: 10 } }),
    expiring: await engine.grants.listExpiringGrants({ ...window, at, page: { limit: 10 } }),
    claims: await engine.claims.listClaims({ page: { limit: 10 } }),
  });
  const before = await snapshot();
  await assert.rejects(
    () => engine.grants.listExpiringGrants(window),
    (error) => error instanceof GrantApplicationError && error.name === "InvalidGrantQueryError",
  );
  await assert.rejects(
    () => engine.grants.listExpiringGrants({ ...window, at: null }),
    (error) => error instanceof GrantApplicationError && error.name === "InvalidGrantQueryError",
  );
  assert.deepEqual(await snapshot(), before);
});

test("cursor pages are bound to the authorized company and rejected across companies", async () => {
  const { engine: engineA } = setup("company-cursor-a");
  const { engine: engineB } = setup("company-cursor-b");
  await seedReadModels(engineA);
  await seedReadModels(engineB);
  const at = "2026-03-10T10:00:00.000Z";
  const expiringFilter = {
    from: "2026-03-15T00:00:00.000Z",
    to: "2026-04-15T00:00:00.000Z",
    at,
    counterpartyId: "cp-1",
  };
  const cases = [
    {
      name: "listPolicies",
      fetch: (engine, page) => engine.policies.listPolicies({ page }),
    },
    {
      name: "getApplicablePolicies",
      fetch: (engine, page) =>
        engine.policies.getApplicablePolicies({
          direction: "issued",
          sellableId: "sellable-1",
          counterpartyId: "cp-1",
          page,
        }),
    },
    {
      name: "listGrants",
      fetch: (engine, page) => engine.grants.listGrants({ counterpartyId: "cp-1", page }),
    },
    {
      name: "listCoverage",
      fetch: (engine, page) => engine.grants.listCoverage({ at, counterpartyId: "cp-1", page }),
    },
    {
      name: "listExpiringGrants",
      fetch: (engine, page) => engine.grants.listExpiringGrants({ ...expiringFilter, page }),
    },
    {
      name: "listClaims",
      fetch: (engine, page) => engine.claims.listClaims({ page }),
    },
  ];
  const snapshotB = [];
  for (const testCase of cases) {
    snapshotB.push(await testCase.fetch(engineB, { limit: 10 }));
  }
  for (const testCase of cases) {
    const firstA = await testCase.fetch(engineA, { limit: 1 });
    assert.equal(typeof firstA.nextCursor, "string", `${testCase.name} must issue a cursor`);
    await assert.rejects(
      () => testCase.fetch(engineB, { limit: 1, cursor: firstA.nextCursor }),
      (error) => error instanceof PaginationError && error.name === "InvalidPageCursorError",
      `${testCase.name} must reject a cursor issued for another company`,
    );
  }
  const afterB = [];
  for (const testCase of cases) {
    afterB.push(await testCase.fetch(engineB, { limit: 10 }));
  }
  assert.deepEqual(afterB, snapshotB);
});

test("default page limit is 50 and requests above max are rejected", async () => {
  const { engine } = setup("company-default");
  for (let index = 0; index < 51; index += 1) {
    const id = `policy-${String(index).padStart(2, "0")}`;
    await engine.policies.createPolicy(policyInput({ id }));
  }
  const page = await engine.policies.listPolicies();
  assert.equal(page.items.length, 50);
  assert.equal(typeof page.nextCursor, "string");
  assert.equal("total" in page, false);
  await assert.rejects(
    () => engine.policies.listPolicies({ page: { limit: 101 } }),
    (error) => error instanceof PaginationError && error.name === "InvalidPageLimitError",
  );
});
