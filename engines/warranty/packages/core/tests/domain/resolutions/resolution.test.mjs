import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimId,
  ClaimResolution,
  DomainError,
  Quantity,
  RESOLUTION_EFFECTS,
  RESOLUTION_LINE_KINDS,
  ResolutionError,
  ResolutionLine,
} from "../../../dist/internal.js";

function lineInput(overrides = {}) {
  return {
    lineId: "line-1",
    kind: "repair",
    quantity: Quantity.fromDecimal("1.50"),
    ...overrides,
  };
}

function resolutionInput(overrides = {}) {
  const lines = overrides.lines ?? [
    ResolutionLine.create(lineInput()),
    ResolutionLine.create(
      lineInput({ lineId: "line-2", kind: "reject", quantity: "1", description: "Sin cobertura" }),
    ),
  ];
  return {
    claimId: ClaimId.from("claim-1"),
    revision: 1,
    lines,
    actorId: "actor-review",
    reason: "Decision inicial",
    recordedAt: "2026-03-11T10:00:00.000Z",
    claimQuantity: Quantity.fromDecimal("2.50"),
    ...overrides,
  };
}

test("ResolutionLine validates kinds, effects, exact quantities and required descriptions", () => {
  assert.deepEqual(RESOLUTION_LINE_KINDS, ["repair", "replacement", "refund", "reject", "other"]);
  assert.deepEqual(RESOLUTION_EFFECTS, ["preserve", "transfer", "terminate"]);

  const repair = ResolutionLine.create(lineInput({ notes: "Taller autorizado" }));
  assert.equal(repair.lineId, "line-1");
  assert.equal(repair.kind, "repair");
  assert.equal(repair.effect, "preserve");
  assert.equal(repair.quantity.toDecimal(), "1.50");
  assert.equal(repair.notes, "Taller autorizado");
  assert.equal(repair.isReject, false);
  assert.equal(Object.isFrozen(repair), true);

  assert.equal(
    ResolutionLine.create(lineInput({ kind: "replacement", quantity: "2" })).effect,
    "transfer",
  );
  assert.equal(
    ResolutionLine.create(lineInput({ kind: "refund", quantity: "2", effect: "terminate" })).effect,
    "terminate",
  );
  assert.equal(
    ResolutionLine.create(lineInput({ kind: "refund", quantity: "2" })).effect,
    "preserve",
  );
  const other = ResolutionLine.create(
    lineInput({ kind: "other", quantity: "1", effect: "terminate", description: "Acuerdo" }),
  );
  assert.equal(other.effect, "terminate");
  const reject = ResolutionLine.create(
    lineInput({ kind: "reject", quantity: "1", description: "Fuera de cobertura" }),
  );
  assert.equal(reject.isReject, true);
  assert.equal(reject.effect, "preserve");

  for (const [overrides, name] of [
    [{ lineId: " " }, "InvalidResolutionLineIdError"],
    [{ kind: "unknown" }, "InvalidResolutionLineKindError"],
    [{ effect: "transfer" }, "ResolutionEffectNotAllowedError"],
    [{ kind: "replacement", effect: "preserve" }, "ResolutionEffectNotAllowedError"],
    [{ kind: "reject", effect: "terminate", description: "x" }, "ResolutionEffectNotAllowedError"],
    [{ kind: "other", description: "x" }, "InvalidResolutionEffectError"],
    [{ kind: "other", effect: "transfer", description: "x" }, "ResolutionEffectNotAllowedError"],
    [{ quantity: "0" }, "InvalidResolutionQuantityError"],
    [{ quantity: "-1" }, "InvalidResolutionQuantityError"],
    [{ quantity: "abc" }, "InvalidResolutionQuantityError"],
    [{ kind: "reject" }, "ResolutionLineDescriptionRequiredError"],
    [{ kind: "reject", description: " " }, "InvalidResolutionLineDescriptionError"],
    [{ kind: "other", effect: "preserve" }, "ResolutionLineDescriptionRequiredError"],
    [
      { kind: "other", effect: "preserve", description: "" },
      "InvalidResolutionLineDescriptionError",
    ],
    [{ notes: " " }, "InvalidResolutionLineNotesError"],
    [{ description: " " }, "InvalidResolutionLineDescriptionError"],
  ]) {
    assert.throws(
      () => ResolutionLine.create(lineInput(overrides)),
      (error) =>
        error instanceof DomainError && error instanceof ResolutionError && error.name === name,
      name,
    );
  }
});

test("ClaimResolution enforces exact sum, unit subject lines, revisions and immutability", () => {
  const input = resolutionInput();
  const resolution = ClaimResolution.create(input);
  assert.equal(resolution.claimId.value, "claim-1");
  assert.equal(resolution.revision, 1);
  assert.equal(resolution.actorId, "actor-review");
  assert.equal(resolution.reason, "Decision inicial");
  assert.equal(resolution.recordedAt.toISOString(), "2026-03-11T10:00:00.000Z");
  assert.deepEqual(
    resolution.lines.map((line) => line.lineId),
    ["line-1", "line-2"],
  );
  assert.equal(resolution.totalQuantity().toDecimal(), "2.50");
  assert.equal(resolution.effectiveQuantity().toDecimal(), "1.50");
  assert.equal(resolution.reservedQuantity().toDecimal(), "1.50");
  assert.equal(resolution.allRejected, false);
  assert.equal(Object.isFrozen(resolution), true);
  assert.equal(Object.isFrozen(resolution.lines), true);

  const returned = resolution.recordedAt;
  returned.setUTCFullYear(1999);
  assert.equal(resolution.recordedAt.toISOString(), "2026-03-11T10:00:00.000Z");

  const allReject = ClaimResolution.create(
    resolutionInput({
      lines: [
        ResolutionLine.create(
          lineInput({ lineId: "line-2", kind: "reject", quantity: "2.50", description: "No" }),
        ),
      ],
    }),
  );
  assert.equal(allReject.allRejected, true);
  assert.equal(allReject.effectiveQuantity().toDecimal(), "0");
  assert.equal(allReject.reservedQuantity().toDecimal(), "0");

  // Las lineas se ordenan por lineId para paridad deterministica entre adaptadores.
  const unsorted = ClaimResolution.create(
    resolutionInput({
      lines: [
        ResolutionLine.create(lineInput({ lineId: "b", quantity: "1" })),
        ResolutionLine.create(
          lineInput({ lineId: "a", kind: "reject", quantity: "1.50", description: "No" }),
        ),
      ],
    }),
  );
  assert.deepEqual(
    unsorted.lines.map((line) => line.lineId),
    ["a", "b"],
  );

  const unit = ClaimResolution.create(
    resolutionInput({
      claimQuantity: Quantity.one(),
      unitSubject: true,
      lines: [ResolutionLine.create(lineInput({ quantity: "1" }))],
    }),
  );
  assert.equal(unit.revision, 1);

  for (const [overrides, name] of [
    [{ claimId: "claim-1" }, "InvalidResolutionClaimIdError"],
    [{ revision: 0 }, "InvalidResolutionRevisionError"],
    [{ revision: 1.5 }, "InvalidResolutionRevisionError"],
    [{ lines: [] }, "InvalidResolutionLinesError"],
    [{ actorId: " " }, "InvalidResolutionActorIdError"],
    [{ reason: " " }, "InvalidResolutionReasonError"],
    [{ recordedAt: "bad" }, "InvalidResolutionRecordedAtError"],
    [{ claimQuantity: Quantity.fromDecimal("3") }, "ResolutionQuantitySumMismatchError"],
    [
      {
        lines: [
          ResolutionLine.create(lineInput({ lineId: "dup" })),
          ResolutionLine.create(lineInput({ lineId: "dup", quantity: "1" })),
        ],
      },
      "DuplicateResolutionLineIdError",
    ],
  ]) {
    assert.throws(
      () => ClaimResolution.create(resolutionInput(overrides)),
      (error) =>
        error instanceof DomainError && error instanceof ResolutionError && error.name === name,
      name,
    );
  }

  // Un reclamo de unidad no puede repartir su cantidad en dos lineas ni usar cantidad distinta de 1.
  assert.throws(
    () =>
      ClaimResolution.create(
        resolutionInput({
          claimQuantity: Quantity.fromDecimal("2"),
          unitSubject: true,
          lines: [
            ResolutionLine.create(lineInput({ lineId: "1", quantity: "1" })),
            ResolutionLine.create(
              lineInput({ lineId: "2", kind: "reject", quantity: "1", description: "x" }),
            ),
          ],
        }),
      ),
    (error) =>
      error instanceof DomainError &&
      error instanceof ResolutionError &&
      error.name === "ResolutionUnitSubjectLineError",
  );
  assert.throws(
    () =>
      ClaimResolution.create(
        resolutionInput({
          claimQuantity: Quantity.fromDecimal("2"),
          unitSubject: true,
          lines: [ResolutionLine.create(lineInput({ quantity: "2" }))],
        }),
      ),
    (error) =>
      error instanceof DomainError &&
      error instanceof ResolutionError &&
      error.name === "ResolutionUnitSubjectLineError",
  );
});
