import test from "node:test";
import assert from "node:assert/strict";
import {
  DomainError,
  PolicyCoverage,
  PolicyError,
  PolicyId,
  Term,
  WarrantyPolicy,
  WarrantyPolicySnapshot,
} from "../../../dist/internal.js";

function coverage(overrides = {}) {
  return new PolicyCoverage({
    description: "Falla mecanica cubierta",
    inclusions: ["Repuesto", "Mano de obra"],
    exclusions: ["Danio por golpe"],
    ...overrides,
  });
}

function policyProps(overrides = {}) {
  return {
    id: PolicyId.from("policy-1"),
    name: "Standard 12 months",
    description: "Cobertura base",
    direction: "issued",
    startsOn: "invoice",
    term: new Term(12, "month"),
    coverage: coverage(),
    replacementPolicy: "remaining",
    ...overrides,
  };
}

test("Policy coverage copies and freezes its lists and validates text", () => {
  const inclusions = ["Repuesto"];
  const exclusions = ["Golpe"];
  const value = new PolicyCoverage({
    description: "Cobertura base",
    inclusions,
    exclusions,
  });
  inclusions.push("Mutado despues");
  exclusions.push("Mutado despues");

  assert.equal(Object.isFrozen(value), true);
  assert.equal(Object.isFrozen(value.inclusions), true);
  assert.equal(Object.isFrozen(value.exclusions), true);
  assert.deepEqual(value.inclusions, ["Repuesto"]);
  assert.deepEqual(value.exclusions, ["Golpe"]);
  assert.equal(value.toJSON().description, "Cobertura base");
  assert.equal(
    value.equals(
      new PolicyCoverage({
        description: "Cobertura base",
        inclusions: ["Repuesto"],
        exclusions: ["Golpe"],
      }),
    ),
    true,
  );

  for (const invalid of [
    { description: "" },
    { description: "   " },
    { description: "ok", inclusions: "not-a-list" },
    { description: "ok", exclusions: ["ok", "  "] },
    { description: "ok", inclusions: [null] },
    null,
    [],
  ]) {
    assert.throws(
      () => new PolicyCoverage(invalid),
      (error) => {
        assert.ok(error instanceof PolicyError);
        assert.ok(error instanceof DomainError);
        assert.equal(error.name, "InvalidPolicyCoverageError");
        return true;
      },
    );
  }
});

test("Policy construction validates immutable fields and freezes the entity", () => {
  const policy = WarrantyPolicy.create(policyProps());

  assert.ok(policy.id instanceof PolicyId);
  assert.equal(policy.id.value, "policy-1");
  assert.equal(policy.name, "Standard 12 months");
  assert.equal(policy.description, "Cobertura base");
  assert.equal(policy.direction, "issued");
  assert.equal(policy.startsOn, "invoice");
  assert.equal(policy.term.length, 12);
  assert.equal(policy.term.unit, "month");
  assert.equal(policy.replacementPolicy, "remaining");
  assert.equal(policy.active, true);
  assert.equal(policy.version, 1);
  assert.equal(Object.isFrozen(policy), true);

  const minimal = WarrantyPolicy.create(
    policyProps({
      description: undefined,
      coverage: new PolicyCoverage({ description: "Solo descripcion" }),
    }),
  );
  assert.equal(minimal.description, undefined);
  assert.deepEqual(minimal.coverage.inclusions, []);
  assert.deepEqual(minimal.coverage.exclusions, []);
});

test("Policy construction rejects invalid values with named domain errors", () => {
  const cases = [
    [() => WarrantyPolicy.create(policyProps({ name: "  " })), "InvalidPolicyNameError"],
    [
      () => WarrantyPolicy.create(policyProps({ description: "" })),
      "InvalidPolicyDescriptionError",
    ],
    [
      () => WarrantyPolicy.create(policyProps({ startsOn: "checkout" })),
      "InvalidPolicyStartsOnError",
    ],
    [
      () => WarrantyPolicy.create(policyProps({ replacementPolicy: "replace" })),
      "InvalidPolicyReplacementPolicyError",
    ],
    [
      () => WarrantyPolicy.create(policyProps({ term: { length: 1, unit: "day" } })),
      "InvalidPolicyTermError",
    ],
    [
      () => WarrantyPolicy.create(policyProps({ coverage: { description: "x" } })),
      "InvalidPolicyCoverageError",
    ],
    [() => WarrantyPolicy.create(policyProps({ active: "yes" })), "InvalidPolicyActiveError"],
    [() => WarrantyPolicy.create(policyProps({ id: "policy-1" })), "InvalidPolicyError"],
    [() => WarrantyPolicy.create(null), "InvalidPolicyError"],
  ];

  for (const [run, expectedName] of cases) {
    assert.throws(
      () => run(),
      (error) => {
        assert.ok(error instanceof DomainError);
        assert.equal(error.name, expectedName);
        return true;
      },
      expectedName,
    );
  }

  assert.throws(
    () => WarrantyPolicy.create(policyProps({ direction: "both" })),
    (error) => {
      assert.equal(error.name, "InvalidDirectionError");
      return true;
    },
  );
});

test("Policy revisions increment version monotonically while lifecycle stays logical", () => {
  const original = WarrantyPolicy.create(policyProps());

  const revised = original.revise({
    name: "Gold 24 months",
    term: new Term(24, "month"),
    replacementPolicy: "restart",
  });
  assert.equal(revised.id.equals(original.id), true);
  assert.equal(revised.name, "Gold 24 months");
  assert.equal(revised.term.length, 24);
  assert.equal(revised.term.unit, "month");
  assert.equal(revised.replacementPolicy, "restart");
  assert.equal(revised.version, 2);
  assert.equal(revised.active, true);
  assert.equal(original.version, 1);
  assert.equal(original.name, "Standard 12 months");

  const latest = revised.revise({ description: null });
  assert.equal(latest.version, 3);
  assert.equal(latest.description, undefined);
  assert.equal(latest.name, "Gold 24 months");

  const inactive = latest.deactivate();
  assert.equal(inactive.active, false);
  assert.equal(inactive.version, 4);
  assert.equal(inactive.name, "Gold 24 months");
  assert.equal(Object.isFrozen(inactive), true);

  const active = inactive.activate();
  assert.equal(active.active, true);
  assert.equal(active.version, 5);
  assert.equal(inactive.active, false);

  assert.throws(
    () => active.withActive("false"),
    (error) => {
      assert.ok(error instanceof PolicyError);
      assert.equal(error.name, "InvalidPolicyActiveError");
      return true;
    },
  );
});

test("Policy snapshots freeze complete conditions and never follow revisions or baja", () => {
  const policy = WarrantyPolicy.create(policyProps());
  const snapshot = WarrantyPolicySnapshot.capture(policy, "unit");

  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(snapshot.policyId.equals(policy.id), true);
  assert.equal(snapshot.policyVersion, 1);
  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(snapshot.name, "Standard 12 months");
  assert.equal(snapshot.direction, "issued");
  assert.equal(snapshot.startsOn, "invoice");
  assert.equal(snapshot.term.length, 12);
  assert.equal(snapshot.term.unit, "month");
  assert.equal(snapshot.coverage.description, "Falla mecanica cubierta");
  assert.deepEqual(snapshot.coverage.inclusions, ["Repuesto", "Mano de obra"]);
  assert.deepEqual(snapshot.coverage.exclusions, ["Danio por golpe"]);
  assert.equal(snapshot.replacementPolicy, "remaining");
  assert.equal(snapshot.tracking, "unit");
  assert.equal(WarrantyPolicySnapshot.capture(policy, "unit").equals(snapshot), true);
  assert.equal(WarrantyPolicySnapshot.capture(policy, "quantity").equals(snapshot), false);

  const revised = policy.revise({
    name: "Changed later",
    direction: "received",
    coverage: coverage({ description: "Otra cobertura" }),
  });
  const inactive = revised.deactivate();
  const later = WarrantyPolicySnapshot.capture(inactive, "quantity");
  assert.equal(later.policyVersion, 3);
  assert.equal(later.schemaVersion, 1);
  assert.equal(later.tracking, "quantity");

  assert.equal(snapshot.policyVersion, 1);
  assert.equal(snapshot.name, "Standard 12 months");
  assert.equal(snapshot.direction, "issued");
  assert.equal(snapshot.coverage.description, "Falla mecanica cubierta");
  assert.equal(snapshot.tracking, "unit");

  assert.throws(
    () => WarrantyPolicySnapshot.capture(policy, "serial"),
    (error) => {
      assert.ok(error instanceof PolicyError);
      assert.equal(error.name, "InvalidPolicyTrackingError");
      return true;
    },
  );
  assert.throws(
    () => WarrantyPolicySnapshot.capture({ version: 1 }, "unit"),
    (error) => {
      assert.ok(error instanceof PolicyError);
      assert.equal(error.name, "InvalidPolicySnapshotError");
      return true;
    },
  );
});

test("Policy rehydration keeps the stored version and validates every field", () => {
  const restored = WarrantyPolicy.rehydrate({
    ...policyProps({ name: "Stored revision", description: undefined }),
    active: false,
    version: 7,
  });

  assert.equal(restored.id.value, "policy-1");
  assert.equal(restored.name, "Stored revision");
  assert.equal(restored.description, undefined);
  assert.equal(restored.active, false);
  assert.equal(restored.version, 7);
  assert.equal(Object.isFrozen(restored), true);

  for (const version of [0, -1, 1.5, "2", undefined]) {
    assert.throws(
      () => WarrantyPolicy.rehydrate({ ...policyProps(), version }),
      (error) => {
        assert.ok(error instanceof PolicyError);
        assert.equal(error.name, "InvalidPolicyVersionError");
        return true;
      },
      String(version),
    );
  }
  assert.throws(
    () => WarrantyPolicy.rehydrate(null),
    (error) => {
      assert.ok(error instanceof PolicyError);
      assert.equal(error.name, "InvalidPolicyError");
      return true;
    },
  );
});

test("Policy snapshot rehydration keeps its stored versions and complete conditions", () => {
  const snapshot = WarrantyPolicySnapshot.rehydrate({
    policyId: PolicyId.from("policy-1"),
    policyVersion: 4,
    schemaVersion: 2,
    name: "Frozen conditions",
    description: "Cobertura historica",
    direction: "received",
    startsOn: "delivery",
    term: new Term(6, "month"),
    coverage: coverage({ inclusions: ["Motor"], exclusions: ["Uso comercial"] }),
    replacementPolicy: "manual",
    tracking: "unit",
  });

  assert.equal(snapshot.policyId.value, "policy-1");
  assert.equal(snapshot.policyVersion, 4);
  assert.equal(snapshot.schemaVersion, 2);
  assert.equal(snapshot.name, "Frozen conditions");
  assert.equal(snapshot.description, "Cobertura historica");
  assert.equal(snapshot.direction, "received");
  assert.equal(snapshot.startsOn, "delivery");
  assert.equal(snapshot.term.length, 6);
  assert.equal(snapshot.term.unit, "month");
  assert.deepEqual(snapshot.coverage.inclusions, ["Motor"]);
  assert.deepEqual(snapshot.coverage.exclusions, ["Uso comercial"]);
  assert.equal(snapshot.replacementPolicy, "manual");
  assert.equal(snapshot.tracking, "unit");
  assert.equal(Object.isFrozen(snapshot), true);

  for (const [overrides, name] of [
    [{ policyId: "policy-1" }, "InvalidPolicySnapshotError"],
    [{ policyVersion: 0 }, "InvalidPolicyVersionError"],
    [{ schemaVersion: 0 }, "InvalidPolicySnapshotError"],
    [{ tracking: "serial" }, "InvalidPolicyTrackingError"],
    [{ term: { length: 1, unit: "day" } }, "InvalidPolicyTermError"],
  ]) {
    assert.throws(
      () =>
        WarrantyPolicySnapshot.rehydrate({
          policyId: PolicyId.from("policy-1"),
          policyVersion: 1,
          schemaVersion: 1,
          name: "Frozen",
          direction: "issued",
          startsOn: "invoice",
          term: new Term(1, "month"),
          coverage: coverage(),
          replacementPolicy: "remaining",
          tracking: "quantity",
          ...overrides,
        }),
      (error) => {
        assert.ok(error instanceof PolicyError);
        assert.equal(error.name, name);
        return true;
      },
      name,
    );
  }
});
