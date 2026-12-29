import test from "node:test";
import assert from "node:assert/strict";
import {
  AssignmentError,
  AssignmentId,
  CounterpartyId,
  DomainError,
  PolicyId,
  SellableId,
  WarrantyPolicyAssignment,
} from "../../../dist/internal.js";

function assignmentProps(overrides = {}) {
  return {
    id: AssignmentId.from("assignment-1"),
    policyId: PolicyId.from("policy-1"),
    sellableId: SellableId.from("sellable-1"),
    ...overrides,
  };
}

test("Assignment validates references and freezes general and specific forms", () => {
  const general = WarrantyPolicyAssignment.create(assignmentProps());
  assert.equal(general.id.value, "assignment-1");
  assert.equal(general.policyId.value, "policy-1");
  assert.equal(general.sellableId.value, "sellable-1");
  assert.equal(general.counterpartyId, undefined);
  assert.equal(general.active, true);
  assert.equal(Object.isFrozen(general), true);

  const specific = WarrantyPolicyAssignment.create(
    assignmentProps({ counterpartyId: CounterpartyId.from("counterparty-1"), active: false }),
  );
  assert.equal(specific.counterpartyId.value, "counterparty-1");
  assert.equal(specific.active, false);

  const activated = specific.activate();
  assert.equal(activated.active, true);
  assert.equal(activated.id.equals(specific.id), true);
  assert.equal(activated.counterpartyId.equals(specific.counterpartyId), true);
  assert.equal(specific.active, false);

  const deactivated = activated.deactivate();
  assert.equal(deactivated.active, false);
  assert.equal(activated.active, true);
});

test("Assignment rejects malformed construction with named domain errors", () => {
  const cases = [
    [
      () => WarrantyPolicyAssignment.create(assignmentProps({ id: "assignment-1" })),
      "InvalidAssignmentError",
    ],
    [
      () => WarrantyPolicyAssignment.create(assignmentProps({ policyId: "policy-1" })),
      "InvalidAssignmentError",
    ],
    [
      () => WarrantyPolicyAssignment.create(assignmentProps({ sellableId: "sellable-1" })),
      "InvalidAssignmentError",
    ],
    [
      () => WarrantyPolicyAssignment.create(assignmentProps({ counterpartyId: "counterparty-1" })),
      "InvalidAssignmentError",
    ],
    [
      () => WarrantyPolicyAssignment.create(assignmentProps({ active: "yes" })),
      "InvalidAssignmentActiveError",
    ],
    [() => WarrantyPolicyAssignment.create(null), "InvalidAssignmentError"],
  ];

  for (const [run, expectedName] of cases) {
    assert.throws(
      () => run(),
      (error) => {
        assert.ok(error instanceof AssignmentError);
        assert.ok(error instanceof DomainError);
        assert.equal(error.name, expectedName);
        return true;
      },
      expectedName,
    );
  }
});
