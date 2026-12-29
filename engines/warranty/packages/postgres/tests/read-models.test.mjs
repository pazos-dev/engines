import test from "node:test";
import assert from "node:assert/strict";
import {
  CompanyScope,
  GrantApplicationError,
  PaginationError,
  createWarrantyEngine,
} from "@pazos-dev/warranty-core";
import { InMemoryWarrantyPolicyStore } from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";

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

async function seed(store) {
  const engine = createWarrantyEngine({
    store,
    clock: fixedClock(),
    idGenerator: createIds(),
  });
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
    await engine.grants.registerManualGrant({
      id,
      direction: "issued",
      subject: {
        kind: "quantity",
        sellableId: "sellable-1",
        quantity: "5",
        physicalReferences: [{ type: "serial", value: "SN-1" }],
      },
      counterpartyId: id === "grant-b" || id === "grant-a" ? "cp-1" : "cp-2",
      snapshot: snapshotRef("policy-a"),
      actorId: "actor-grant",
      reason: "Alta manual",
      idempotencyKey: `manual-${id}`,
      recordedAt: "2026-01-01T00:00:00.000Z",
      startsAt: "2026-03-01T00:00:00.000Z",
    });
  }
  await engine.grants.registerGrant({
    id: "grant-source",
    direction: "issued",
    subject: { kind: "quantity", sellableId: "sellable-1", quantity: "5" },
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

  for (const [id, grantId] of [
    ["claim-b", "grant-b"],
    ["claim-a", "grant-a"],
    ["claim-\uE000", "grant-b"],
  ]) {
    await engine.claims.openClaim({
      id,
      grantId,
      counterpartyId: "cp-1",
      quantity: "1",
      description: `Claim ${id}`,
      actorId: "actor-open",
      openedAt: "2026-03-10T10:00:00.000Z",
      idempotencyKey: `open-${id}`,
    });
  }
  return engine;
}

function assertNoCompanyId(value) {
  if (typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoCompanyId(item);
    return;
  }
  assert.equal("companyId" in value, false);
  for (const nested of Object.values(value)) assertNoCompanyId(nested);
}

async function collectPages(fetchPage, limit) {
  const items = [];
  let cursor;
  for (;;) {
    const page = await fetchPage({ limit, ...(cursor !== undefined ? { cursor } : {}) });
    items.push(...page.items);
    if (page.nextCursor === undefined) break;
    cursor = page.nextCursor;
  }
  return items;
}

async function exerciseReadModels(engine) {
  const at = "2026-03-10T10:00:00.000Z";
  const policies = await engine.policies.listPolicies({ page: { limit: 2, total: true } });
  const policiesWalked = await collectPages((page) => engine.policies.listPolicies({ page }), 2);
  const applicable = await engine.policies.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
    counterpartyId: "cp-1",
    page: { limit: 1, total: true },
  });
  const applicableWalked = await collectPages(
    (page) =>
      engine.policies.getApplicablePolicies({
        direction: "issued",
        sellableId: "sellable-1",
        counterpartyId: "cp-1",
        page,
      }),
    1,
  );
  const grants = await engine.grants.listGrants({
    direction: "issued",
    physicalReference: { type: "serial", value: "SN-1" },
    page: { limit: 2, total: true },
  });
  const grantsWalked = await collectPages(
    (page) =>
      engine.grants.listGrants({
        counterpartyId: "cp-1",
        page,
      }),
    2,
  );
  const grantsActive = await engine.grants.listGrants({
    at,
    status: "active",
    counterpartyId: "cp-1",
    page: { limit: 1, total: true },
  });
  const coverage = await engine.grants.listCoverage({
    at,
    status: "active",
    counterpartyId: "cp-1",
    page: { limit: 2, total: true },
  });
  const coverageWalked = await collectPages(
    (page) =>
      engine.grants.listCoverage({
        at,
        status: "active",
        counterpartyId: "cp-1",
        page,
      }),
    1,
  );
  const expiring = await engine.grants.listExpiringGrants({
    from: "2026-03-15T00:00:00.000Z",
    to: "2026-04-15T00:00:00.000Z",
    at,
    counterpartyId: "cp-1",
    page: { limit: 1, total: true },
  });
  const expiringWalked = await collectPages(
    (page) =>
      engine.grants.listExpiringGrants({
        from: "2026-03-15T00:00:00.000Z",
        to: "2026-04-15T00:00:00.000Z",
        at,
        counterpartyId: "cp-1",
        page,
      }),
    1,
  );
  const claims = await engine.claims.listClaims({
    status: "open",
    openedAtFrom: at,
    openedAtTo: at,
    page: { limit: 2, total: true },
  });
  const claimsWalked = await collectPages((page) => engine.claims.listClaims({ page }), 2);
  return {
    policies,
    policiesWalked,
    applicable,
    applicableWalked,
    grants,
    grantsWalked,
    grantsActive,
    coverage,
    coverageWalked,
    expiring,
    expiringWalked,
    claims,
    claimsWalked,
  };
}

test("read models: memory and PostgreSQL parity, cursor traversal, total and tenant isolation", async () => {
  await withDatabase(async (admin, app) => {
    const scopeA = new CompanyScope("company-read-a", "actor-1");
    const memoryStore = new InMemoryWarrantyPolicyStore(scopeA);
    const pgStore = new PostgresWarrantyPolicyStore(app, scopeA);
    const memory = await seed(memoryStore);
    const postgres = await seed(pgStore);

    const memoryResult = await exerciseReadModels(memory);
    const postgresResult = await exerciseReadModels(postgres);
    assert.deepEqual(postgresResult, memoryResult);

    assert.equal(memoryResult.policies.total, 4);
    assert.equal(memoryResult.policies.items.length, 2);
    assert.equal(memoryResult.policiesWalked.length, 4);
    assert.deepEqual(
      memoryResult.policiesWalked.map((item) => item.id),
      ["policy-a", "policy-b", "policy-\uE000", "policy-😀"],
    );
    assert.equal(memoryResult.applicable.total, 3);
    assert.equal(memoryResult.applicableWalked.length, 3);
    assert.equal(memoryResult.grants.total, 4);
    assert.equal(memoryResult.grantsWalked.length, 3);
    assert.equal(memoryResult.grantsActive.total, 3);
    assert.equal(memoryResult.coverage.total, 3);
    assert.equal(memoryResult.coverageWalked.length, 3);
    assert.equal(memoryResult.expiring.total, 3);
    assert.equal(memoryResult.expiringWalked.length, 3);
    assert.equal(memoryResult.claims.total, 3);
    assert.equal(memoryResult.claimsWalked.length, 3);
    assert.deepEqual(
      memoryResult.claimsWalked.map((item) => item.id),
      ["claim-a", "claim-b", "claim-\uE000"],
    );
    assertNoCompanyId(memoryResult);
    assertNoCompanyId(postgresResult);

    const before = await postgres.policies.listPolicies({ page: { limit: 10 } });
    const invalid = await postgres.policies.listPolicies({ page: { cursor: "tampered" } }).then(
      () => null,
      (error) => error,
    );
    assert.ok(invalid instanceof PaginationError);
    assert.equal(invalid.name, "InvalidPageCursorError");
    const limitError = await postgres.grants.listGrants({ page: { limit: 101 } }).then(
      () => null,
      (error) => error,
    );
    assert.ok(limitError instanceof PaginationError);
    assert.equal(limitError.name, "InvalidPageLimitError");
    const after = await postgres.policies.listPolicies({ page: { limit: 10 } });
    assert.deepEqual(after.items, before.items);

    const scopeB = new CompanyScope("company-read-b", "actor-2");
    const otherPg = new PostgresWarrantyPolicyStore(app, scopeB);
    const other = createWarrantyEngine({
      store: otherPg,
      clock: fixedClock(),
      idGenerator: createIds("other"),
    });
    assert.deepEqual((await other.policies.listPolicies()).items, []);
    assert.deepEqual((await other.grants.listGrants()).items, []);
    assert.deepEqual((await other.claims.listClaims()).items, []);
    const filteredOther = await other.policies.getApplicablePolicies({
      direction: "issued",
      sellableId: "sellable-1",
    });
    assert.deepEqual(filteredOther.items, []);
  });
});

test("read models: listExpiringGrants requires an explicit at instant in PostgreSQL", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-expiring-at", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const engine = await seed(store);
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
});

test("read models: cursor pages are bound to the company scope in PostgreSQL", async () => {
  await withDatabase(async (_admin, app) => {
    const scopeA = new CompanyScope("company-cursor-pg-a", "actor-1");
    const scopeB = new CompanyScope("company-cursor-pg-b", "actor-2");
    const engineA = await seed(new PostgresWarrantyPolicyStore(app, scopeA));
    const engineB = await seed(new PostgresWarrantyPolicyStore(app, scopeB));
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
});
