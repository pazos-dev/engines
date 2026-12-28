import test from "node:test";
import assert from "node:assert/strict";
import {
  ApplicationError,
  AssignmentCommands,
  AssignmentApplicationError,
  CompanyScope,
  DirectionError,
  InMemoryWarrantyPolicyStore,
  PolicyApplicationError,
  PolicyCommands,
  PolicyError,
  PolicyQueries,
  SellableIdError,
  TermError,
} from "../../dist/internal.js";

function createIds(prefix = "id") {
  let next = 0;
  return {
    newId() {
      next += 1;
      return `${prefix}-${next}`;
    },
  };
}

function setup(companyId = "company-a", prefix = "id") {
  const scope = new CompanyScope(companyId, "actor-1");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const idGenerator = createIds(prefix);
  return {
    scope,
    store,
    idGenerator,
    policies: new PolicyCommands(store, { idGenerator }),
    assignments: new AssignmentCommands(store, { idGenerator }),
    queries: new PolicyQueries(store),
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

test("createPolicy returns a plain dto without company and validates inputs", async () => {
  const { policies, queries } = setup();
  const created = await policies.createPolicy(createPolicyInput());

  assert.equal(created.id, "id-1");
  assert.equal(created.name, "Standard 12 months");
  assert.equal(created.version, 1);
  assert.equal(created.active, true);
  assert.equal(created.term.length, 12);
  assert.equal(created.term.unit, "month");
  assert.deepEqual(created.coverage.inclusions, ["Repuesto"]);
  assert.deepEqual(created.coverage.exclusions, ["Golpe"]);
  assert.equal("companyId" in created, false);
  assert.equal(Object.getPrototypeOf(created), Object.prototype);

  assert.deepEqual(await queries.getPolicy("id-1"), created);
  assert.equal(await queries.getPolicy("missing"), null);

  await assert.rejects(
    () => policies.createPolicy(createPolicyInput({ name: " " })),
    (error) => error instanceof PolicyError && error.name === "InvalidPolicyNameError",
  );
  await assert.rejects(
    () => policies.createPolicy(createPolicyInput({ direction: "both" })),
    (error) => error instanceof DirectionError && error.name === "InvalidDirectionError",
  );
  await assert.rejects(
    () => policies.createPolicy(createPolicyInput({ term: { length: 0, unit: "month" } })),
    (error) => error instanceof TermError && error.name === "InvalidTermLengthError",
  );
  await assert.rejects(
    () => policies.createPolicy(createPolicyInput({ coverage: { description: "" } })),
    (error) => error instanceof PolicyError && error.name === "InvalidPolicyCoverageError",
  );
  await assert.rejects(
    () => policies.createPolicy(null),
    (error) => error instanceof ApplicationError && error.name === "InvalidPolicyCommandError",
  );
  // Un rechazo de validacion no crea ni consume estado persistido.
  assert.equal((await queries.listPolicies()).length, 1);
});

test("revisePolicy increments versions monotonically and rejects stale revisions", async () => {
  const { policies, queries } = setup();
  const created = await policies.createPolicy(createPolicyInput());

  const revised = await policies.revisePolicy({
    policyId: created.id,
    expectedVersion: 1,
    name: "Gold 24 months",
    term: { length: 24, unit: "month" },
    replacementPolicy: "restart",
  });
  assert.equal(revised.id, created.id);
  assert.equal(revised.version, 2);
  assert.equal(revised.name, "Gold 24 months");
  assert.equal(revised.term.length, 24);
  assert.equal(revised.replacementPolicy, "restart");

  const latest = await policies.revisePolicy({
    policyId: created.id,
    description: null,
    coverage: { description: "Solo mecanica", inclusions: [], exclusions: ["Agua"] },
  });
  assert.equal(latest.version, 3);
  assert.equal(latest.description, undefined);
  assert.deepEqual(latest.coverage.exclusions, ["Agua"]);
  assert.equal(latest.name, "Gold 24 months");
  assert.equal((await queries.getPolicy(created.id)).version, 3);

  await assert.rejects(
    () => policies.revisePolicy({ policyId: created.id, expectedVersion: 1, name: "Stale" }),
    (error) =>
      error instanceof PolicyApplicationError && error.name === "PolicyVersionConflictError",
  );
  await assert.rejects(
    () => policies.revisePolicy({ policyId: "missing", name: "Ghost" }),
    (error) => error instanceof PolicyApplicationError && error.name === "PolicyNotFoundError",
  );
  assert.equal((await queries.getPolicy(created.id)).version, 3);
});

test("deactivating and reactivating a policy is logical and keeps revisions", async () => {
  const { policies, queries } = setup();
  const created = await policies.createPolicy(createPolicyInput());
  await policies.revisePolicy({ policyId: created.id, name: "Version 2" });

  const inactive = await policies.deactivatePolicy(created.id);
  assert.equal(inactive.active, false);
  assert.equal(inactive.version, 3);
  assert.equal(inactive.name, "Version 2");
  assert.equal((await queries.getPolicy(created.id)).active, false);

  assert.deepEqual(
    (await queries.listPolicies({ activeOnly: true })).map((policy) => policy.id),
    [],
  );
  assert.deepEqual(
    (await queries.listPolicies({ activeOnly: false })).map((policy) => policy.id),
    [created.id],
  );

  const active = await policies.activatePolicy(created.id);
  assert.equal(active.active, true);
  assert.equal(active.version, 4);
  assert.equal(active.name, "Version 2");
  assert.deepEqual(
    (await queries.listPolicies({ activeOnly: true })).map((policy) => policy.id),
    [created.id],
  );
});

test("policy snapshots freeze complete conditions per policy, version and tracking", async () => {
  const { policies, queries } = setup();
  const created = await policies.createPolicy(createPolicyInput());

  const first = await policies.createPolicySnapshot({
    policyId: created.id,
    tracking: "quantity",
  });
  assert.equal(first.policyId, created.id);
  assert.equal(first.policyVersion, 1);
  assert.equal(first.schemaVersion, 1);
  assert.equal(first.tracking, "quantity");
  assert.equal(first.name, "Standard 12 months");
  assert.deepEqual(first.coverage.inclusions, ["Repuesto"]);

  const repeated = await policies.createPolicySnapshot({
    policyId: created.id,
    tracking: "quantity",
  });
  assert.deepEqual(repeated, first);

  const unit = await policies.createPolicySnapshot({ policyId: created.id, tracking: "unit" });
  assert.equal(unit.policyId, created.id);
  assert.equal(unit.policyVersion, 1);
  assert.equal(unit.tracking, "unit");
  assert.equal(unit.name, "Standard 12 months");

  await policies.revisePolicy({
    policyId: created.id,
    name: "Changed later",
    direction: "received",
    coverage: { description: "Otra cobertura", inclusions: [], exclusions: [] },
  });
  const revisedQuantity = await policies.createPolicySnapshot({
    policyId: created.id,
    tracking: "quantity",
  });
  assert.equal(revisedQuantity.policyVersion, 2);
  assert.equal(revisedQuantity.schemaVersion, 1);
  assert.equal(revisedQuantity.name, "Changed later");
  assert.equal(revisedQuantity.direction, "received");
  assert.equal(revisedQuantity.tracking, "quantity");

  await policies.deactivatePolicy(created.id);
  await assert.rejects(
    () => policies.createPolicySnapshot({ policyId: created.id, tracking: "unit" }),
    (error) => error instanceof PolicyApplicationError && error.name === "PolicyInactiveError",
  );

  assert.deepEqual(
    await queries.getPolicySnapshot({
      policyId: created.id,
      policyVersion: 1,
      tracking: "quantity",
    }),
    first,
  );
  assert.deepEqual(
    await queries.getPolicySnapshot({ policyId: created.id, policyVersion: 1, tracking: "unit" }),
    unit,
  );
  assert.deepEqual(
    await queries.getPolicySnapshot({
      policyId: created.id,
      policyVersion: 2,
      tracking: "quantity",
    }),
    revisedQuantity,
  );
  assert.equal(
    await queries.getPolicySnapshot({ policyId: created.id, policyVersion: 2, tracking: "unit" }),
    null,
  );
  assert.equal(
    await queries.getPolicySnapshot({
      policyId: created.id,
      policyVersion: 99,
      tracking: "quantity",
    }),
    null,
  );
});

test("createPolicySnapshot rejects a new snapshot for an inactive policy", async () => {
  const { policies } = setup();
  const inactive = await policies.createPolicy(createPolicyInput({ active: false }));

  await assert.rejects(
    () => policies.createPolicySnapshot({ policyId: inactive.id, tracking: "quantity" }),
    (error) => error instanceof PolicyApplicationError && error.name === "PolicyInactiveError",
  );
});

test("assignPolicy rejects duplicate logical keys and supports specific counterparties", async () => {
  const { policies, assignments, queries } = setup();
  const policy = await policies.createPolicy(createPolicyInput());

  const general = await assignments.assignPolicy({
    policyId: policy.id,
    sellableId: "sellable-1",
  });
  assert.equal(general.id, "id-2");
  assert.equal(general.policyId, policy.id);
  assert.equal(general.sellableId, "sellable-1");
  assert.equal("counterpartyId" in general, false);
  assert.equal(general.active, true);

  await assert.rejects(
    () =>
      assignments.assignPolicy({
        policyId: policy.id,
        sellableId: "sellable-1",
      }),
    (error) =>
      error instanceof AssignmentApplicationError && error.name === "AssignmentAlreadyExistsError",
  );

  const specific = await assignments.assignPolicy({
    policyId: policy.id,
    sellableId: "sellable-1",
    counterpartyId: "counterparty-1",
  });
  assert.equal(specific.counterpartyId, "counterparty-1");
  assert.notEqual(specific.id, general.id);

  await assert.rejects(
    () =>
      assignments.assignPolicy({
        policyId: "missing-policy",
        sellableId: "sellable-1",
      }),
    (error) => error instanceof PolicyApplicationError && error.name === "PolicyNotFoundError",
  );
  await assert.rejects(
    () => assignments.assignPolicy({ policyId: policy.id, sellableId: "  " }),
    (error) => error instanceof SellableIdError && error.name === "InvalidSellableIdError",
  );

  const inactive = await assignments.deactivateAssignment(general.id);
  assert.equal(inactive.active, false);
  assert.equal(inactive.id, general.id);
  await assert.rejects(
    () =>
      assignments.assignPolicy({
        policyId: policy.id,
        sellableId: "sellable-1",
      }),
    (error) =>
      error instanceof AssignmentApplicationError && error.name === "AssignmentAlreadyExistsError",
  );
  const reactivated = await assignments.activateAssignment(general.id);
  assert.equal(reactivated.active, true);
  await assert.rejects(
    () => assignments.activateAssignment("missing-assignment"),
    (error) =>
      error instanceof AssignmentApplicationError && error.name === "AssignmentNotFoundError",
  );

  const applicable = await queries.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
  });
  assert.equal(applicable.length, 1);
  assert.equal(applicable[0].assignments.length, 1);
});

test("bulk assignment is idempotent by natural key and reports created and existing", async () => {
  const { policies, assignments, queries } = setup();
  const policy = await policies.createPolicy(createPolicyInput());
  const preexisting = await assignments.assignPolicy({
    policyId: policy.id,
    sellableId: "sellable-1",
  });

  const first = await assignments.assignPoliciesBulk({
    policyId: policy.id,
    sellableIds: ["sellable-1", "sellable-2", "sellable-3"],
  });
  assert.equal(first.policyId, policy.id);
  assert.deepEqual(
    first.created.map((item) => item.sellableId),
    ["sellable-2", "sellable-3"],
  );
  assert.deepEqual(
    first.existing.map((item) => item.sellableId),
    ["sellable-1"],
  );
  assert.equal(first.existing[0].id, preexisting.id);
  assert.deepEqual(
    first.items.map((item) => [item.sellableId, item.status]),
    [
      ["sellable-1", "existing"],
      ["sellable-2", "created"],
      ["sellable-3", "created"],
    ],
  );

  const replay = await assignments.assignPoliciesBulk({
    policyId: policy.id,
    sellableIds: ["sellable-1", "sellable-2", "sellable-3"],
  });
  assert.deepEqual(replay.created, []);
  assert.deepEqual(
    replay.existing.map((item) => item.sellableId),
    ["sellable-1", "sellable-2", "sellable-3"],
  );
  assert.deepEqual(
    replay.items.map((item) => item.assignment.id),
    first.items.map((item) => item.assignment.id),
  );

  for (const sellableId of ["sellable-1", "sellable-2", "sellable-3"]) {
    const applicable = await queries.getApplicablePolicies({
      direction: "issued",
      sellableId,
    });
    assert.equal(applicable.length, 1);
    assert.equal(applicable[0].assignments.length, 1);
  }

  await assert.rejects(
    () => assignments.assignPoliciesBulk({ policyId: "missing", sellableIds: ["sellable-1"] }),
    (error) => error instanceof PolicyApplicationError && error.name === "PolicyNotFoundError",
  );
  await assert.rejects(
    () => assignments.assignPoliciesBulk({ policyId: policy.id, sellableIds: "sellable-1" }),
    (error) =>
      error instanceof AssignmentApplicationError && error.name === "InvalidAssignmentCommandError",
  );
});

test("direction compatibility filters policies without cross-direction equivalence", async () => {
  const { policies, assignments, queries } = setup();
  const issued = await policies.createPolicy(createPolicyInput({ name: "Issued" }));
  const received = await policies.createPolicy(
    createPolicyInput({ name: "Received", direction: "received" }),
  );
  await assignments.assignPolicy({ policyId: issued.id, sellableId: "sellable-1" });
  await assignments.assignPolicy({ policyId: received.id, sellableId: "sellable-1" });
  await assignments.assignPolicy({ policyId: issued.id, sellableId: "sellable-2" });

  const issuedCandidates = await queries.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
  });
  assert.deepEqual(
    issuedCandidates.map((candidate) => candidate.policy.id),
    [issued.id],
  );

  const receivedCandidates = await queries.getApplicablePolicies({
    direction: "received",
    sellableId: "sellable-1",
  });
  assert.deepEqual(
    receivedCandidates.map((candidate) => candidate.policy.id),
    [received.id],
  );

  const none = await queries.getApplicablePolicies({
    direction: "received",
    sellableId: "sellable-2",
  });
  assert.deepEqual(none, []);

  await assert.rejects(
    () =>
      queries.getApplicablePolicies({
        direction: "both",
        sellableId: "sellable-1",
      }),
    (error) => error instanceof DirectionError && error.name === "InvalidDirectionError",
  );
});

test("applicable policies expose general and counterparty candidates without priority inference", async () => {
  const { policies, assignments, queries } = setup();
  const generalOnly = await policies.createPolicy(createPolicyInput({ name: "General only" }));
  const specificOnly = await policies.createPolicy(
    createPolicyInput({ name: "Counterparty only" }),
  );
  const both = await policies.createPolicy(createPolicyInput({ name: "Both kinds" }));
  const unassigned = await policies.createPolicy(createPolicyInput({ name: "Unassigned" }));

  const generalAssignment = await assignments.assignPolicy({
    policyId: generalOnly.id,
    sellableId: "sellable-1",
  });
  await assignments.assignPolicy({
    policyId: specificOnly.id,
    sellableId: "sellable-1",
    counterpartyId: "counterparty-1",
  });
  await assignments.assignPolicy({ policyId: both.id, sellableId: "sellable-1" });
  const bothSpecific = await assignments.assignPolicy({
    policyId: both.id,
    sellableId: "sellable-1",
    counterpartyId: "counterparty-1",
  });

  const withCounterparty = await queries.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
    counterpartyId: "counterparty-1",
  });
  assert.deepEqual(
    withCounterparty.map((candidate) => candidate.policy.id).toSorted(),
    [generalOnly.id, specificOnly.id, both.id].toSorted(),
  );
  assert.equal(
    withCounterparty.some((candidate) => candidate.policy.id === unassigned.id),
    false,
  );

  const general = withCounterparty.find((candidate) => candidate.policy.id === generalOnly.id);
  assert.deepEqual(general.assignments, [
    { assignmentId: generalAssignment.id, specificity: "general" },
  ]);

  const specific = withCounterparty.find((candidate) => candidate.policy.id === specificOnly.id);
  assert.equal(specific.assignments.length, 1);
  assert.equal(specific.assignments[0].specificity, "counterparty");
  assert.equal(typeof specific.assignments[0].assignmentId, "string");

  const mixed = withCounterparty.find((candidate) => candidate.policy.id === both.id);
  assert.deepEqual(
    mixed.assignments.toSorted((left, right) =>
      left.assignmentId.localeCompare(right.assignmentId),
    ),
    [
      { assignmentId: fullGeneralId(mixed), specificity: "general" },
      { assignmentId: bothSpecific.id, specificity: "counterparty" },
    ].toSorted((left, right) => left.assignmentId.localeCompare(right.assignmentId)),
  );

  const withoutCounterparty = await queries.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
  });
  assert.deepEqual(
    withoutCounterparty.map((candidate) => candidate.policy.id).toSorted(),
    [generalOnly.id, both.id].toSorted(),
  );
  const mixedGeneral = withoutCounterparty.find((candidate) => candidate.policy.id === both.id);
  assert.equal(mixedGeneral.assignments.length, 1);
  assert.equal(mixedGeneral.assignments[0].specificity, "general");

  const otherCounterparty = await queries.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
    counterpartyId: "counterparty-2",
  });
  assert.deepEqual(
    otherCounterparty.map((candidate) => candidate.policy.id).toSorted(),
    [generalOnly.id, both.id].toSorted(),
  );

  await assignments.deactivateAssignment(generalAssignment.id);
  await policies.deactivatePolicy(specificOnly.id);
  const afterBaja = await queries.getApplicablePolicies({
    direction: "issued",
    sellableId: "sellable-1",
    counterpartyId: "counterparty-1",
  });
  assert.deepEqual(
    afterBaja.map((candidate) => candidate.policy.id),
    [both.id],
  );
});

function fullGeneralId(candidate) {
  const match = candidate.assignments.find((item) => item.specificity === "general");
  return match.assignmentId;
}

test("listPolicies filters by direction, activeOnly and assigned sellable", async () => {
  const { policies, assignments, queries } = setup();
  const issuedActive = await policies.createPolicy(createPolicyInput({ name: "Issued active" }));
  const issuedInactive = await policies.createPolicy(
    createPolicyInput({ name: "Issued inactive" }),
  );
  const receivedActive = await policies.createPolicy(
    createPolicyInput({ name: "Received active", direction: "received" }),
  );
  await policies.deactivatePolicy(issuedInactive.id);
  await assignments.assignPolicy({ policyId: issuedActive.id, sellableId: "sellable-1" });
  await assignments.assignPolicy({ policyId: receivedActive.id, sellableId: "sellable-2" });

  const all = await queries.listPolicies();
  assert.deepEqual(
    all.map((policy) => policy.id),
    [issuedActive.id, issuedInactive.id, receivedActive.id],
  );
  assert.deepEqual(
    (await queries.listPolicies({ direction: "issued" })).map((policy) => policy.id),
    [issuedActive.id, issuedInactive.id],
  );
  assert.deepEqual(
    (await queries.listPolicies({ activeOnly: true })).map((policy) => policy.id),
    [issuedActive.id, receivedActive.id],
  );
  assert.deepEqual(
    (await queries.listPolicies({ sellableId: "sellable-1" })).map((policy) => policy.id),
    [issuedActive.id],
  );
  assert.deepEqual(
    (
      await queries.listPolicies({
        direction: "issued",
        activeOnly: true,
        sellableId: "sellable-1",
      })
    ).map((policy) => policy.id),
    [issuedActive.id],
  );
  assert.deepEqual(
    (await queries.listPolicies({ sellableId: "sellable-3" })).map((policy) => policy.id),
    [],
  );

  await assert.rejects(
    () => queries.listPolicies({ activeOnly: "yes" }),
    (error) => error instanceof PolicyApplicationError && error.name === "InvalidPolicyQueryError",
  );
});

test("company scope isolates in-memory data and rejects a mismatched scope", async () => {
  const companyA = setup("company-a", "a");
  const companyB = setup("company-b", "b");
  const policy = await companyA.policies.createPolicy(createPolicyInput());

  assert.equal(await companyB.queries.getPolicy(policy.id), null);
  assert.deepEqual(await companyB.queries.listPolicies(), []);
  await assert.rejects(
    () =>
      companyB.assignments.assignPolicy({
        policyId: policy.id,
        sellableId: "sellable-1",
      }),
    (error) => error instanceof PolicyApplicationError && error.name === "PolicyNotFoundError",
  );
  await assert.rejects(
    () => companyA.store.run(companyB.scope, async () => "should not run"),
    (error) =>
      error instanceof PolicyApplicationError && error.name === "WarrantyCompanyScopeMismatchError",
  );

  const createdB = await companyB.policies.createPolicy(createPolicyInput({ name: "Company B" }));
  assert.notEqual(createdB.id, policy.id);
  assert.equal(createdB.name, "Company B");
  assert.equal(await companyA.queries.getPolicy(createdB.id), null);
  assert.equal((await companyA.queries.listPolicies()).length, 1);
  assert.equal((await companyB.queries.listPolicies()).length, 1);
});
