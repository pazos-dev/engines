import test from "node:test";
import assert from "node:assert/strict";
import {
  AssignmentCommands,
  CompanyScope,
  InMemoryWarrantyPolicyStore,
  PolicyApplicationError,
  PolicyCommands,
  PolicyId,
  PolicyQueries,
  SellableId,
} from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore, WarrantyPostgresError } from "../dist/index.js";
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

function createPolicyInput(overrides = {}) {
  return {
    name: "Standard 12 months",
    description: "Cobertura base",
    direction: "issued",
    startsOn: "invoice",
    term: { length: 12, unit: "month" },
    coverage: {
      description: "Falla mecanica cubierta",
      inclusions: ["Repuesto"],
      exclusions: ["Golpe"],
    },
    replacementPolicy: "remaining",
    ...overrides,
  };
}

async function rejectionName(promise) {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return error instanceof Error ? error.name : "unknown";
  }
}

async function parityScenario(store) {
  const policies = new PolicyCommands(store, { idGenerator: createIds() });
  const assignments = new AssignmentCommands(store, { idGenerator: createIds("bulk") });
  const queries = new PolicyQueries(store);

  const created = await policies.createPolicy(createPolicyInput({ id: "policy-1" }));
  const duplicatePolicy = await rejectionName(
    policies.createPolicy(createPolicyInput({ id: "policy-1", name: "Duplicate" })),
  );
  const inactive = await policies.createPolicy(
    createPolicyInput({ id: "policy-2", name: "Issued inactive", active: false }),
  );
  const received = await policies.createPolicy(
    createPolicyInput({ id: "policy-3", name: "Received active", direction: "received" }),
  );

  const firstSnapshot = await policies.createPolicySnapshot({
    policyId: "policy-1",
    tracking: "quantity",
  });
  const repeatedSnapshot = await policies.createPolicySnapshot({
    policyId: "policy-1",
    tracking: "quantity",
  });
  const unitSnapshot = await policies.createPolicySnapshot({
    policyId: "policy-1",
    tracking: "unit",
  });

  const revised = await policies.revisePolicy({
    policyId: "policy-1",
    expectedVersion: 1,
    name: "Gold 24 months",
    term: { length: 24, unit: "month" },
    replacementPolicy: "restart",
  });
  const staleRevision = await rejectionName(
    policies.revisePolicy({ policyId: "policy-1", expectedVersion: 1, name: "Stale" }),
  );
  const missingRevision = await rejectionName(
    policies.revisePolicy({ policyId: "missing", name: "Ghost" }),
  );

  const secondSnapshot = await policies.createPolicySnapshot({
    policyId: "policy-1",
    tracking: "unit",
  });
  const deactivated = await policies.deactivatePolicy("policy-1");
  const reactivated = await policies.activatePolicy("policy-1");
  const missingDeactivate = await rejectionName(policies.deactivatePolicy("missing"));

  const general = await assignments.assignPolicy({
    id: "assignment-1",
    policyId: "policy-1",
    sellableId: "sellable-1",
  });
  const duplicateAssignment = await rejectionName(
    assignments.assignPolicy({
      policyId: "policy-1",
      sellableId: "sellable-1",
    }),
  );
  const specific = await assignments.assignPolicy({
    id: "assignment-2",
    policyId: "policy-1",
    sellableId: "sellable-1",
    counterpartyId: "counterparty-1",
  });
  const receivedAssignment = await assignments.assignPolicy({
    id: "assignment-3",
    policyId: "policy-3",
    sellableId: "sellable-1",
  });
  const inactiveAssignment = await assignments.assignPolicy({
    id: "assignment-4",
    policyId: "policy-2",
    sellableId: "sellable-1",
  });
  const missingPolicyAssignment = await rejectionName(
    assignments.assignPolicy({ policyId: "missing", sellableId: "sellable-1" }),
  );
  const duplicateAssignmentId = await rejectionName(
    assignments.assignPolicy({
      id: "assignment-1",
      policyId: "policy-1",
      sellableId: "sellable-2",
    }),
  );

  const bulkFirst = await assignments.assignPoliciesBulk({
    policyId: "policy-1",
    sellableIds: ["sellable-1", "sellable-2", "sellable-3"],
  });
  const bulkReplay = await assignments.assignPoliciesBulk({
    policyId: "policy-1",
    sellableIds: ["sellable-1", "sellable-2", "sellable-3"],
  });
  const missingPolicyBulk = await rejectionName(
    assignments.assignPoliciesBulk({ policyId: "missing", sellableIds: ["sellable-1"] }),
  );

  const applicableIssued = await queries.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
    counterpartyId: "counterparty-1",
  });
  const applicableWithoutCounterparty = await queries.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
  });
  const applicableReceived = await queries.getApplicablePolicies({
    direction: "received",
    sellableId: "sellable-1",
  });

  const deactivatedGeneral = await assignments.deactivateAssignment("assignment-1");
  const applicableAfterDeactivate = await queries.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
    counterpartyId: "counterparty-1",
  });
  const reactivatedGeneral = await assignments.activateAssignment("assignment-1");
  const missingAssignment = await rejectionName(
    assignments.activateAssignment("missing-assignment"),
  );
  await assignments.deactivateAssignment("assignment-2");
  const applicableSpecificOff = await queries.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
    counterpartyId: "counterparty-1",
  });
  await assignments.activateAssignment("assignment-2");
  await policies.deactivatePolicy("policy-1");
  const applicablePolicyOff = await queries.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
    counterpartyId: "counterparty-1",
  });
  await policies.activatePolicy("policy-1");

  return {
    created,
    duplicatePolicy,
    inactive,
    received,
    firstSnapshot,
    repeatedSnapshot,
    unitSnapshot,
    revised,
    staleRevision,
    missingRevision,
    secondSnapshot,
    deactivated,
    reactivated,
    missingDeactivate,
    general,
    duplicateAssignment,
    specific,
    receivedAssignment,
    inactiveAssignment,
    missingPolicyAssignment,
    duplicateAssignmentId,
    bulkFirst,
    bulkReplay,
    missingPolicyBulk,
    applicableIssued,
    applicableWithoutCounterparty,
    applicableReceived,
    deactivatedGeneral,
    applicableAfterDeactivate,
    reactivatedGeneral,
    missingAssignment,
    applicableSpecificOff,
    applicablePolicyOff,
    snapshots: {
      first: await queries.getPolicySnapshot({
        policyId: "policy-1",
        policyVersion: 1,
        tracking: "quantity",
      }),
      unit: await queries.getPolicySnapshot({
        policyId: "policy-1",
        policyVersion: 1,
        tracking: "unit",
      }),
      second: await queries.getPolicySnapshot({
        policyId: "policy-1",
        policyVersion: 2,
        tracking: "unit",
      }),
      missing: await queries.getPolicySnapshot({
        policyId: "policy-1",
        policyVersion: 99,
        tracking: "quantity",
      }),
    },
    policyAfterRevisions: await queries.getPolicy("policy-1"),
    lists: {
      all: await queries.listPolicies(),
      issued: await queries.listPolicies({ direction: "issued" }),
      active: await queries.listPolicies({ activeOnly: true }),
      inactive: await queries.listPolicies({ activeOnly: false }),
      sellable: await queries.listPolicies({ sellableId: "sellable-1" }),
      combined: await queries.listPolicies({
        direction: "issued",
        activeOnly: true,
        sellableId: "sellable-1",
      }),
      emptySellable: await queries.listPolicies({ sellableId: "sellable-missing" }),
    },
  };
}

test("repository: Postgres matches memory for policies, snapshots, assignments and queries", async () => {
  const memoryScope = new CompanyScope("company-a", "actor-1");
  const memory = await parityScenario(new InMemoryWarrantyPolicyStore(memoryScope));

  await withDatabase(async (_admin, app) => {
    const postgresScope = new CompanyScope("company-a", "actor-1");
    const postgres = await parityScenario(new PostgresWarrantyPolicyStore(app, postgresScope));
    assert.deepEqual(postgres, memory);

    const applicable = postgres.applicableIssued;
    assert.equal(applicable.length, 1);
    assert.equal(applicable[0].policy.id, "policy-1");
    assert.equal(applicable[0].assignments.length, 2);
    assert.deepEqual(
      applicable[0].assignments.map((item) => item.specificity),
      ["general", "counterparty"],
    );
    assert.equal(postgres.snapshots.first.name, "Standard 12 months");
    assert.equal(postgres.snapshots.unit.name, "Standard 12 months");
    assert.equal(postgres.snapshots.unit.tracking, "unit");
    assert.equal(postgres.snapshots.second.name, "Gold 24 months");
    assert.equal(postgres.snapshots.second.tracking, "unit");
    assert.equal(postgres.snapshots.first.policyVersion, 1);
    assert.equal(postgres.bulkFirst.created.length, 2);
    assert.equal(postgres.bulkFirst.existing.length, 1);
    assert.deepEqual(postgres.bulkReplay.created, []);
  });
});

test("repository: rejected unit of work rolls back policies, assignments and snapshots", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds() });
    const assignments = new AssignmentCommands(store, { idGenerator: createIds("bulk") });
    const queries = new PolicyQueries(store);

    await policies.createPolicy(createPolicyInput({ id: "policy-kept" }));

    await assert.rejects(
      store.run(scope, async () => {
        await policies.createPolicy(createPolicyInput({ id: "policy-rolled-back" }));
        await policies.createPolicySnapshot({ policyId: "policy-kept", tracking: "quantity" });
        await assignments.assignPolicy({
          id: "assignment-rolled-back",
          policyId: "policy-kept",
          sellableId: "sellable-rolled-back",
        });
        throw new Error("force rollback");
      }),
      /force rollback/,
    );

    assert.deepEqual(
      (await queries.listPolicies()).map((policy) => policy.id),
      ["policy-kept"],
    );
    assert.equal(await queries.getPolicy("policy-rolled-back"), null);
    assert.deepEqual(
      await store.assignments.findBySellable(SellableId.from("sellable-rolled-back")),
      [],
    );
    assert.equal(
      await queries.getPolicySnapshot({
        policyId: "policy-kept",
        policyVersion: 1,
        tracking: "quantity",
      }),
      null,
    );
  });
});

test("repository: rejects invalid scopes and mismatched unit of work scopes", async () => {
  await withDatabase(async (_admin, app) => {
    for (const scope of [
      undefined,
      null,
      {},
      { companyId: "" },
      { companyId: "   " },
      { companyId: 7 },
      { companyId: "company-a", actorId: "" },
    ]) {
      assert.throws(
        () => new PostgresWarrantyPolicyStore(app, scope),
        (error) => {
          assert.ok(error instanceof WarrantyPostgresError);
          assert.equal(error.name, "InvalidCompanyScopeError");
          return true;
        },
        JSON.stringify(scope),
      );
    }

    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const other = new CompanyScope("company-b", "actor-1");
    await assert.rejects(
      store.run(other, async () => "never"),
      (error) => {
        assert.ok(error instanceof PolicyApplicationError);
        assert.equal(error.name, "WarrantyCompanyScopeMismatchError");
        return true;
      },
    );
    await assert.rejects(store.run(scope, "not a function"), (error) => {
      assert.ok(error instanceof PolicyApplicationError);
      assert.equal(error.name, "InvalidPolicyCommandError");
      return true;
    });

    const policies = new PolicyCommands(store, { idGenerator: createIds() });
    const queries = new PolicyQueries(store);
    const nested = await store.run(scope, async () => {
      await policies.createPolicy(createPolicyInput({ id: "policy-nested" }));
      return store.run(scope, () =>
        policies.createPolicy(createPolicyInput({ id: "policy-nested-sibling" })),
      );
    });
    assert.equal(nested.id, "policy-nested-sibling");
    await assert.rejects(
      () =>
        store.run(scope, async () => {
          await policies.createPolicy(createPolicyInput({ id: "policy-nested-read" }));
          return queries.listPolicies();
        }),
      (error) => {
        assert.ok(error instanceof WarrantyPostgresError);
        assert.equal(error.name, "ReadSnapshotConflictError");
        return true;
      },
    );
    assert.deepEqual(
      (await queries.listPolicies()).map((policy) => policy.id),
      ["policy-nested", "policy-nested-sibling"],
    );
  });
});

test("repository: concurrent revisions let one win and reject the stale version", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds() });
    const queries = new PolicyQueries(store);
    await policies.createPolicy(createPolicyInput({ id: "policy-race" }));

    const results = await Promise.allSettled([
      policies.revisePolicy({
        policyId: "policy-race",
        expectedVersion: 1,
        name: "Winner A",
      }),
      policies.revisePolicy({
        policyId: "policy-race",
        expectedVersion: 1,
        name: "Winner B",
      }),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.name, "PolicyVersionConflictError");

    const stored = await queries.getPolicy("policy-race");
    assert.equal(stored.version, 2);
    assert.equal(stored.name, fulfilled[0].value.name);
    assert.equal(
      (await policies.createPolicySnapshot({ policyId: "policy-race", tracking: "quantity" }))
        .policyVersion,
      2,
    );
  });
});

test("repository: concurrent deactivation and revision reject the stale writer", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds() });
    const queries = new PolicyQueries(store);
    await policies.createPolicy(createPolicyInput({ id: "policy-toggle-race" }));

    const results = await Promise.allSettled([
      policies.deactivatePolicy("policy-toggle-race", 1),
      policies.revisePolicy({
        policyId: "policy-toggle-race",
        expectedVersion: 1,
        name: "Winner revision",
      }),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.name, "PolicyVersionConflictError");

    const stored = await queries.getPolicy("policy-toggle-race");
    assert.equal(stored.version, 2);
    if (fulfilled[0].value.active === false) {
      assert.equal(stored.active, false);
      assert.equal(stored.name, "Standard 12 months");
    } else {
      assert.equal(stored.active, true);
      assert.equal(stored.name, "Winner revision");
    }
  });
});

test("unit of work: a detached branch cannot use the released client after rollback", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds() });
    await policies.createPolicy(createPolicyInput({ id: "policy-detached" }));

    let release = () => {};
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let detached;
    await assert.rejects(
      store.run(scope, async () => {
        detached = (async () => {
          await gate;
          return store.policies.findById(PolicyId.from("policy-detached"));
        })();
        throw new Error("force rollback");
      }),
      /force rollback/,
    );

    release();
    await assert.rejects(detached, (error) => {
      assert.ok(error instanceof PolicyApplicationError);
      assert.equal(error.name, "InvalidPolicyCommandError");
      return true;
    });
    const surviving = await new PolicyQueries(store).getPolicy("policy-detached");
    assert.equal(surviving.id, "policy-detached");
  });
});

test("repository: concurrent identical snapshot captures return the stored snapshot", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds() });
    const queries = new PolicyQueries(store);
    await policies.createPolicy(createPolicyInput({ id: "policy-snapshot-race" }));

    const results = await Promise.all([
      policies.createPolicySnapshot({ policyId: "policy-snapshot-race", tracking: "quantity" }),
      policies.createPolicySnapshot({ policyId: "policy-snapshot-race", tracking: "quantity" }),
    ]);

    assert.deepEqual(results[0], results[1]);
    assert.deepEqual(
      await queries.getPolicySnapshot({
        policyId: "policy-snapshot-race",
        policyVersion: 1,
        tracking: "quantity",
      }),
      results[0],
    );
  });
});

test("repository: creating a snapshot of an inactive policy is rejected", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds() });
    const queries = new PolicyQueries(store);
    await policies.createPolicy(createPolicyInput({ id: "policy-inactive-snapshot" }));
    await policies.createPolicySnapshot({
      policyId: "policy-inactive-snapshot",
      tracking: "quantity",
    });
    await policies.deactivatePolicy("policy-inactive-snapshot");

    await assert.rejects(
      () =>
        policies.createPolicySnapshot({ policyId: "policy-inactive-snapshot", tracking: "unit" }),
      (error) => error.name === "PolicyInactiveError",
    );
    assert.equal(
      (
        await queries.getPolicySnapshot({
          policyId: "policy-inactive-snapshot",
          policyVersion: 1,
          tracking: "quantity",
        })
      )?.tracking,
      "quantity",
    );
  });
});

test("unit of work: a failed rollback discards the pooled client", async () => {
  const scope = new CompanyScope("company-a", "actor-1");
  const queries = [];
  const releases = [];
  const fakeClient = {
    async query(sql) {
      queries.push(sql);
      if (sql === "rollback") {
        throw new Error("rollback failed");
      }
      return { rows: [], rowCount: 0 };
    },
    release(arg) {
      releases.push(arg);
    },
  };
  const fakePool = {
    async connect() {
      return fakeClient;
    },
  };
  const store = new PostgresWarrantyPolicyStore(fakePool, scope);

  await assert.rejects(
    store.run(scope, async () => {
      throw new Error("work failed");
    }),
    /work failed/,
  );

  assert.ok(queries.includes("begin") && queries.includes("rollback"));
  assert.equal(releases.length, 1);
  assert.ok(releases[0] === true || releases[0] instanceof Error);
  if (releases[0] instanceof Error) {
    assert.equal(releases[0].message, "rollback failed");
  }
});

test("repository: concurrent assignments with the same logical key create one row", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds() });
    const assignments = new AssignmentCommands(store, { idGenerator: createIds("bulk") });
    await policies.createPolicy(createPolicyInput({ id: "policy-race" }));

    const results = await Promise.allSettled([
      assignments.assignPolicy({
        id: "assignment-race-a",
        policyId: "policy-race",
        sellableId: "sellable-race",
      }),
      assignments.assignPolicy({
        id: "assignment-race-b",
        policyId: "policy-race",
        sellableId: "sellable-race",
      }),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.name, "AssignmentAlreadyExistsError");

    const stored = await store.assignments.findBySellable(SellableId.from("sellable-race"));
    assert.equal(stored.length, 1);
    assert.equal(stored[0].id.value, fulfilled[0].value.id);
  });
});
