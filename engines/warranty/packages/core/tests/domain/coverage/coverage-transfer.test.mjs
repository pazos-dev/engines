import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimId,
  CoverageTransfer,
  CoverageTransferError,
  GrantId,
  ReplacementProvenance,
} from "../../../dist/internal.js";

function transferInput(overrides = {}) {
  return {
    id: "transfer-1",
    sourceGrantId: GrantId.from("grant-source"),
    successorGrantId: GrantId.from("grant-successor"),
    claimId: ClaimId.from("claim-1"),
    resolutionRevision: 1,
    lineId: "1",
    executionId: "exec-1",
    quantity: "1.50",
    occurredAt: new Date("2026-03-13T10:00:00.000Z"),
    recordedAt: new Date("2026-03-13T10:05:00.000Z"),
    continuityPolicy: "remaining",
    successorStartsAt: new Date("2026-03-13T10:00:00.000Z"),
    successorEndsAt: new Date("2026-04-01T00:00:00.000Z"),
    actorId: "actor-1",
    reason: "Replacement",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-1",
    },
    ...overrides,
  };
}

function rejection(run) {
  try {
    run();
    return { name: "resolved", message: "" };
  } catch (error) {
    return {
      name: error instanceof Error ? error.name : "unknown",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

test("CoverageTransfer validates positive exact quantity, continuity policy, dates and immutable audit", () => {
  const transfer = CoverageTransfer.create(transferInput());
  assert.equal(transfer.quantity.toDecimal(), "1.50");
  assert.equal(transfer.resolutionRevision, 1);
  assert.equal(transfer.continuityPolicy, "remaining");
  assert.equal(transfer.occurredAt.toISOString(), "2026-03-13T10:00:00.000Z");
  assert.equal(transfer.effectiveAt.toISOString(), "2026-03-13T10:05:00.000Z");
  assert.equal(Object.isFrozen(transfer), true);
  assert.equal(Object.isFrozen(transfer.reference), true);
  assert.equal(CoverageTransfer.rehydrate(transferInput()).equals(transfer), true);

  const remainingExpired = CoverageTransfer.create(
    transferInput({
      occurredAt: new Date("2026-04-05T10:00:00.000Z"),
      successorStartsAt: new Date("2026-04-05T10:00:00.000Z"),
      successorEndsAt: new Date("2026-04-01T00:00:00.000Z"),
      recordedAt: new Date("2026-04-05T10:05:00.000Z"),
    }),
  );
  assert.ok(remainingExpired.successorEndsAt <= remainingExpired.successorStartsAt);

  const manualValid = CoverageTransfer.create(
    transferInput({
      continuityPolicy: "manual",
      successorStartsAt: new Date("2026-04-10T00:00:00.000Z"),
      successorEndsAt: new Date("2026-05-10T00:00:00.000Z"),
    }),
  );
  assert.equal(manualValid.continuityPolicy, "manual");
  assert.equal(
    rejection(() =>
      CoverageTransfer.create(
        transferInput({
          continuityPolicy: "manual",
          successorStartsAt: new Date("2026-04-10T00:00:00.000Z"),
          successorEndsAt: new Date("2026-04-10T00:00:00.000Z"),
        }),
      ),
    ).name,
    "CoverageTransferInvalidPeriodError",
  );
  assert.equal(
    rejection(() =>
      CoverageTransfer.create(
        transferInput({
          continuityPolicy: "restart",
          successorEndsAt: new Date("2026-03-12T00:00:00.000Z"),
        }),
      ),
    ).name,
    "CoverageTransferInvalidPeriodError",
  );
  assert.equal(
    rejection(() =>
      CoverageTransfer.create(
        transferInput({
          reference: { source: "workorder", resourceType: "work-order", resourceId: "wo-1" },
        }),
      ),
    ).name,
    "InvalidCoverageTransferReferenceError",
  );
  assert.equal(
    rejection(() =>
      CoverageTransfer.create(
        transferInput({
          successorGrantId: GrantId.from("grant-source"),
        }),
      ),
    ).name,
    "CoverageTransferInvalidPeriodError",
  );
  assert.equal(
    rejection(() => CoverageTransfer.create(transferInput({ quantity: "0" }))).name,
    "InvalidCoverageTransferQuantityError",
  );
  assert.equal(
    rejection(() => CoverageTransfer.create(transferInput({ continuityPolicy: "other" }))).name,
    "InvalidCoverageTransferPolicyError",
  );
  assert.equal(CoverageTransferError.invalidQuantity() instanceof CoverageTransferError, true);
});

test("CoverageTransfer anchors remaining/restart starts at real delivery and manual lower bound at the effective instant", () => {
  const occurred = new Date("2026-03-13T10:00:00.000Z");
  const effective = new Date("2026-03-13T10:05:00.000Z");
  const remaining = CoverageTransfer.create(
    transferInput({ successorStartsAt: occurred }),
  );
  assert.equal(remaining.successorStartsAt.toISOString(), occurred.toISOString());
  assert.equal(
    rejection(() =>
      CoverageTransfer.create(transferInput({ successorStartsAt: effective })),
    ).name,
    "CoverageTransferInvalidPeriodError",
  );
  const restart = CoverageTransfer.create(
    transferInput({
      continuityPolicy: "restart",
      successorStartsAt: occurred,
      successorEndsAt: new Date("2026-04-13T10:00:00.000Z"),
    }),
  );
  assert.equal(restart.successorStartsAt.toISOString(), occurred.toISOString());
  assert.equal(
    rejection(() =>
      CoverageTransfer.create(
        transferInput({
          continuityPolicy: "restart",
          successorStartsAt: effective,
          successorEndsAt: new Date("2026-04-13T10:05:00.000Z"),
        }),
      ),
    ).name,
    "CoverageTransferInvalidPeriodError",
  );
  assert.equal(
    rejection(() =>
      CoverageTransfer.create(
        transferInput({
          continuityPolicy: "manual",
          successorStartsAt: occurred,
          successorEndsAt: new Date("2026-04-13T10:05:00.000Z"),
        }),
      ),
    ).name,
    "CoverageTransferInvalidPeriodError",
  );
  const manualAtEffective = CoverageTransfer.create(
    transferInput({
      continuityPolicy: "manual",
      successorStartsAt: effective,
      successorEndsAt: new Date("2026-04-13T10:05:00.000Z"),
    }),
  );
  assert.equal(manualAtEffective.continuityPolicy, "manual");
});

test("ReplacementProvenance freezes prior grant, claim, revision, line, execution, transfer and reference", () => {
  const provenance = ReplacementProvenance.create({
    previousGrantId: "grant-source",
    claimId: "claim-1",
    resolutionRevision: 2,
    lineId: "line-1",
    executionId: "exec-1",
    transferId: "transfer-1",
    effectiveAt: new Date("2026-03-13T10:05:00.000Z"),
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-1",
    },
  });
  assert.equal(provenance.previousGrantId.value, "grant-source");
  assert.equal(provenance.claimId.value, "claim-1");
  assert.equal(provenance.resolutionRevision, 2);
  assert.equal(provenance.lineId, "line-1");
  assert.equal(provenance.executionId, "exec-1");
  assert.equal(provenance.transferId, "transfer-1");
  assert.equal(provenance.effectiveAt.toISOString(), "2026-03-13T10:05:00.000Z");
  assert.equal(provenance.reference.resourceId, "rd-1");
  assert.equal(Object.isFrozen(provenance), true);
  assert.equal(Object.isFrozen(provenance.reference), true);
  assert.deepEqual(provenance.toJSON(), {
    previousGrantId: "grant-source",
    claimId: "claim-1",
    resolutionRevision: 2,
    lineId: "line-1",
    executionId: "exec-1",
    transferId: "transfer-1",
    effectiveAt: "2026-03-13T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-1",
    },
  });
  assert.equal(ReplacementProvenance.fromJSON(provenance.toJSON()).equals(provenance), true);
  assert.throws(
    () =>
      ReplacementProvenance.create({
        ...provenance.toJSON(),
        reference: { source: "billing", resourceType: "refund-confirmation", resourceId: "r" },
      }),
    (error) => error.name === "InvalidGrantReplacementProvenanceError",
  );
  assert.throws(
    () =>
      ReplacementProvenance.create({
        ...provenance.toJSON(),
        effectiveAt: "not-an-instant",
      }),
    (error) => error.name === "InvalidGrantReplacementProvenanceError",
  );
});
