import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimId,
  ExecutionError,
  ExecutionReference,
  GrantId,
  WarrantyExecution,
} from "../../../dist/internal.js";

function baseProps(overrides = {}) {
  return {
    id: "exec-1",
    grantId: GrantId.from("grant-1"),
    claimId: ClaimId.from("claim-1"),
    revision: 1,
    lineId: "line-1",
    kind: "repair",
    quantity: "1.50",
    reference: {
      source: "workorder",
      resourceType: "work-order",
      resourceId: "wo-1",
    },
    occurredAt: "2026-03-12T10:00:00.000Z",
    recordedAt: "2026-03-12T10:05:00.000Z",
    actorId: "actor-1",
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

test("WarrantyExecution is immutable with exact quantity, opaque reference and snapshot", () => {
  const execution = WarrantyExecution.create(baseProps());
  assert.equal(execution.id, "exec-1");
  assert.equal(execution.grantId.value, "grant-1");
  assert.equal(execution.claimId.value, "claim-1");
  assert.equal(execution.revision, 1);
  assert.equal(execution.lineId, "line-1");
  assert.equal(execution.kind, "repair");
  assert.equal(execution.effect, "preserve");
  assert.equal(execution.quantity.toDecimal(), "1.50");
  assert.deepEqual(execution.reference.toJSON(), {
    source: "workorder",
    resourceType: "work-order",
    resourceId: "wo-1",
  });
  assert.equal(execution.occurredAt.toISOString(), "2026-03-12T10:00:00.000Z");
  assert.equal(execution.recordedAt.toISOString(), "2026-03-12T10:05:00.000Z");
  assert.equal(execution.actorId, "actor-1");
  assert.equal(Object.isFrozen(execution), true);
  assert.equal(Object.isFrozen(execution.reference), true);
  assert.equal(Object.getPrototypeOf(execution), WarrantyExecution.prototype);
  assert.equal(execution.equals(WarrantyExecution.rehydrate(baseProps())), true);
  assert.equal(
    ExecutionReference.create({ source: "a", resourceType: "b", resourceId: "c" }).toJSON()
      .resourceId,
    "c",
  );
  const copy = execution.occurredAt;
  copy.setUTCFullYear(2000);
  assert.equal(execution.occurredAt.toISOString(), "2026-03-12T10:00:00.000Z");
});

test("WarrantyExecution validates kind, effect snapshots, quantity, reference and instants", () => {
  const repairDefault = WarrantyExecution.create(
    baseProps({ actorId: undefined, process: "sync" }),
  );
  assert.equal(repairDefault.effect, "preserve");
  assert.equal(repairDefault.actorId, undefined);
  assert.equal(repairDefault.process, "sync");

  const refundTerminate = WarrantyExecution.create(
    baseProps({
      kind: "refund",
      effect: "terminate",
      quantity: "2",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-1",
      },
    }),
  );
  assert.equal(refundTerminate.effect, "terminate");
  const otherPreserve = WarrantyExecution.create(
    baseProps({
      kind: "other",
      effect: "preserve",
      reference: { source: "host", resourceType: "evidence", resourceId: "evidence-1" },
    }),
  );
  assert.equal(otherPreserve.effect, "preserve");

  const reject = rejection(() => WarrantyExecution.create(baseProps({ kind: "reject" })));
  assert.equal(reject.name, "ExecutionRejectLineError");
  const replacement = WarrantyExecution.create(
    baseProps({
      kind: "replacement",
      effect: "transfer",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-1",
      },
    }),
  );
  assert.equal(replacement.kind, "replacement");
  assert.equal(replacement.effect, "transfer");
  const replacementPreserve = rejection(() =>
    WarrantyExecution.create(
      baseProps({
        kind: "replacement",
        effect: "preserve",
        reference: {
          source: "host",
          resourceType: "replacement-delivery",
          resourceId: "rd-2",
        },
      }),
    ),
  );
  assert.equal(replacementPreserve.name, "ExecutionEffectNotAllowedError");
  const replacementWrongContract = rejection(() =>
    WarrantyExecution.create(
      baseProps({
        kind: "replacement",
        effect: "transfer",
        reference: {
          source: "workorder",
          resourceType: "work-order",
          resourceId: "wo-replacement",
        },
      }),
    ),
  );
  assert.equal(replacementWrongContract.name, "ExecutionReferenceContractError");
  const repairTransfer = rejection(() =>
    WarrantyExecution.create(baseProps({ kind: "repair", effect: "transfer" })),
  );
  assert.equal(repairTransfer.name, "ExecutionEffectNotAllowedError");
  const otherNoEffect = rejection(() =>
    WarrantyExecution.create(baseProps({ kind: "other", effect: undefined })),
  );
  assert.equal(otherNoEffect.name, "InvalidExecutionEffectError");
  const refundTransfer = rejection(() =>
    WarrantyExecution.create(baseProps({ kind: "refund", effect: "transfer" })),
  );
  assert.equal(refundTransfer.name, "ExecutionEffectNotAllowedError");

  const wrongRepairContract = rejection(() =>
    WarrantyExecution.create(
      baseProps({
        reference: {
          source: "billing",
          resourceType: "refund-confirmation",
          resourceId: "refund-wrong-kind",
        },
      }),
    ),
  );
  assert.equal(wrongRepairContract.name, "ExecutionReferenceContractError");
  const wrongRepairResource = rejection(() =>
    WarrantyExecution.create(
      baseProps({
        reference: { source: "workorder", resourceType: "refund-confirmation", resourceId: "wo-x" },
      }),
    ),
  );
  assert.equal(wrongRepairResource.name, "ExecutionReferenceContractError");
  const wrongRefundContract = rejection(() =>
    WarrantyExecution.create(
      baseProps({
        kind: "refund",
        effect: "preserve",
        reference: { source: "workorder", resourceType: "work-order", resourceId: "wo-refund" },
      }),
    ),
  );
  assert.equal(wrongRefundContract.name, "ExecutionReferenceContractError");
  const wrongOtherContract = rejection(() =>
    WarrantyExecution.create(
      baseProps({
        kind: "other",
        effect: "preserve",
        reference: {
          source: "billing",
          resourceType: "refund-confirmation",
          resourceId: "refund-other",
        },
      }),
    ),
  );
  assert.equal(wrongOtherContract.name, "ExecutionReferenceContractError");

  assert.equal(
    rejection(() => WarrantyExecution.create(baseProps({ id: " " }))).name,
    "InvalidExecutionIdError",
  );
  assert.equal(
    rejection(() => WarrantyExecution.create(baseProps({ revision: 0 }))).name,
    "InvalidExecutionRevisionError",
  );
  assert.equal(
    rejection(() => WarrantyExecution.create(baseProps({ lineId: "" }))).name,
    "InvalidExecutionLineIdError",
  );
  assert.equal(
    rejection(() => WarrantyExecution.create(baseProps({ quantity: "0" }))).name,
    "InvalidExecutionQuantityError",
  );
  assert.equal(
    rejection(() => WarrantyExecution.create(baseProps({ quantity: "-1" }))).name,
    "InvalidExecutionQuantityError",
  );
  assert.equal(
    rejection(() => WarrantyExecution.create(baseProps({ kind: "unknown" }))).name,
    "InvalidExecutionKindError",
  );
  assert.equal(
    rejection(() =>
      WarrantyExecution.create(
        baseProps({ reference: { source: " ", resourceType: "workOrder", resourceId: "wo" } }),
      ),
    ).name,
    "InvalidExecutionReferenceError",
  );
  assert.equal(
    rejection(() =>
      WarrantyExecution.create(
        baseProps({ reference: { source: "work-order", resourceType: "", resourceId: "wo" } }),
      ),
    ).name,
    "InvalidExecutionReferenceError",
  );
  assert.equal(
    rejection(() =>
      WarrantyExecution.create(
        baseProps({
          reference: { source: "work-order", resourceType: "workOrder", resourceId: "" },
        }),
      ),
    ).name,
    "InvalidExecutionReferenceError",
  );
  assert.equal(
    rejection(() => WarrantyExecution.create(baseProps({ occurredAt: "not-a-date" }))).name,
    "InvalidExecutionOccurredAtError",
  );
  assert.equal(
    rejection(() => WarrantyExecution.create(baseProps({ recordedAt: "2026-13-01T00:00:00Z" })))
      .name,
    "InvalidExecutionRecordedAtError",
  );
  assert.equal(
    rejection(() => WarrantyExecution.create(baseProps({ actorId: " " }))).name,
    "InvalidExecutionActorIdError",
  );
  assert.equal(
    rejection(() => WarrantyExecution.create(baseProps({ process: "" }))).name,
    "InvalidExecutionProcessError",
  );
  assert.equal(ExecutionError.invalidQuantity() instanceof ExecutionError, true);
});
