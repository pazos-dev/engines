import test from "node:test";
import assert from "node:assert/strict";

test("API: the package root exposes only facade, DTO contracts, events and errors", async () => {
  const root = await import("../dist/index.js");

  assert.deepEqual(Object.keys(root).toSorted(), [
    "ApplicationError",
    "AssignmentApplicationError",
    "AssignmentError",
    "AssignmentIdError",
    "BILLING_WARRANTY_EVENT_KINDS",
    "BILLING_WARRANTY_GRANT_REQUESTED_TOPIC",
    "BILLING_WARRANTY_PAYLOAD_VERSION",
    "CLAIM_APPROVED_TOPIC",
    "CLAIM_CANCELLED_TOPIC",
    "CLAIM_OPENED_TOPIC",
    "CLAIM_REJECTED_TOPIC",
    "CLAIM_RESOLVED_TOPIC",
    "CLAIM_STATUSES",
    "CLAIM_TERMINAL_STATUSES",
    "CLAIM_TRANSITIONS",
    "COVERAGE_TERMINATED_TOPIC",
    "COVERAGE_TRANSFERRED_TOPIC",
    "ClaimApplicationError",
    "ClaimError",
    "ClaimIdError",
    "CompanyScope",
    "CompanyScopeError",
    "CounterpartyIdError",
    "CoverageError",
    "CoverageTransferError",
    "DIRECTIONS",
    "DirectionError",
    "DomainError",
    "EVIDENCE_KINDS",
    "EXECUTION_CONFIRMED_TOPIC",
    "EXECUTION_REFERENCE_CONTRACTS",
    "EvidenceError",
    "ExecutionError",
    "GRANT_ACTIVATED_TOPIC",
    "GRANT_CANCELLED_TOPIC",
    "GRANT_ORIGINS",
    "GRANT_REGISTERED_TOPIC",
    "GRANT_STATUSES",
    "GrantApplicationError",
    "GrantError",
    "GrantIdError",
    "HISTORICAL_GRANT_STATES",
    "IdempotencyError",
    "OutboxError",
    "PAGE_DEFAULT_LIMIT",
    "PAGE_MAX_LIMIT",
    "POLICY_SNAPSHOT_SCHEMA_VERSION",
    "POLICY_STARTS_ON",
    "PaginationError",
    "PhysicalReferenceError",
    "PolicyApplicationError",
    "PolicyError",
    "PolicyIdError",
    "QuantityError",
    "REPLACEMENT_POLICIES",
    "RESERVATION_STATUSES",
    "RESOLUTION_EFFECTS",
    "RESOLUTION_LINE_KINDS",
    "RESOLUTION_REVISED_TOPIC",
    "ResolutionError",
    "SellableIdError",
    "TRACKING_MODES",
    "TermError",
    "UnitIdError",
    "Warranty",
    "WarrantyIntegrationError",
    "buildClaimApprovedEvent",
    "buildClaimCancelledEvent",
    "buildClaimOpenedEvent",
    "buildClaimRejectedEvent",
    "buildClaimResolvedEvent",
    "buildCoverageTerminatedEvent",
    "buildCoverageTransferredEvent",
    "buildExecutionConfirmedEvent",
    "buildGrantActivatedEvent",
    "buildGrantActivatedSliceEvent",
    "buildGrantCancelledEvent",
    "buildGrantRegisteredEvent",
    "buildResolutionRevisedEvent",
    "claimApprovedPayload",
    "claimCancelledPayload",
    "claimOpenedPayload",
    "claimRejectedPayload",
    "claimResolvedPayload",
    "coverageTerminatedPayload",
    "createWarrantyEngine",
    "decodeBillingWarrantyGrantRequested",
    "executionConfirmedPayload",
    "resolutionRevisedPayload",
  ]);

  for (const internal of [
    "InMemoryWarrantyPolicyStore",
    "PolicyCommands",
    "PolicyQueries",
    "GrantCommands",
    "ClaimCommands",
    "WarrantyPolicy",
    "WarrantyGrant",
    "WarrantyClaim",
    "grantCoverageToDto",
    "resolveCoverageState",
  ]) {
    assert.equal(internal in root, false, `${internal} must not be public`);
  }
});

test("API: the public facade works with an authorized scope and explicit dependencies", async () => {
  const root = await import("../dist/index.js");
  const { InMemoryWarrantyPolicyStore } = await import("../dist/internal.js");
  const scope = new root.CompanyScope("company-api", "actor-1");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const engine = root.createWarrantyEngine({
    store,
    clock: { now: () => new Date("2026-03-10T10:00:00.000Z") },
    idGenerator: { newId: () => "policy-1" },
  });
  const created = await engine.policies.createPolicy({
    name: "Public policy",
    direction: "issued",
    startsOn: "manual",
    term: { length: 1, unit: "month" },
    coverage: { description: "Covered" },
    replacementPolicy: "remaining",
  });
  assert.equal(created.id, "policy-1");
  const page = await engine.policies.listPolicies({ page: { limit: 10, total: true } });
  assert.equal(page.total, 1);
  assert.deepEqual(
    page.items.map((policy) => policy.id),
    ["policy-1"],
  );
});
