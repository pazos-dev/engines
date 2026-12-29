import test from "node:test";
import assert from "node:assert/strict";
import {
  CounterpartyId,
  DomainError,
  EVIDENCE_KINDS,
  EvidenceError,
  EvidenceReference,
  GrantError,
  GrantId,
  GrantSourceFact,
  PhysicalReference,
  PolicyCoverage,
  PolicyError,
  PolicyId,
  Quantity,
  SellableId,
  Term,
  UnitId,
  WarrantyGrant,
  WarrantyPolicy,
  WarrantyPolicySnapshot,
  WarrantySubject,
} from "../../../dist/internal.js";

function coverage(overrides = {}) {
  return new PolicyCoverage({
    description: "Falla mecanica cubierta",
    inclusions: ["Repuesto"],
    exclusions: ["Golpe"],
    ...overrides,
  });
}

function policy(tracking = "quantity", overrides = {}) {
  return WarrantyPolicy.create({
    id: PolicyId.from(overrides.id ?? `policy-${tracking}`),
    name: overrides.name ?? "Standard 12 months",
    description: "Cobertura base",
    direction: overrides.direction ?? "issued",
    startsOn: overrides.startsOn ?? "invoice",
    term: overrides.term ?? new Term(12, "month"),
    coverage: coverage(overrides.coverage),
    replacementPolicy: overrides.replacementPolicy ?? "remaining",
  });
}

function policySnapshot(tracking = "quantity", overrides = {}) {
  return WarrantyPolicySnapshot.capture(policy(tracking, overrides), tracking);
}

function unitSnapshot(direction = "issued") {
  return policySnapshot("unit", { direction });
}

function quantitySubject(quantity = "2.50", physicalReferences = []) {
  return WarrantySubject.quantity({
    sellableId: SellableId.from("sellable-1"),
    quantity: Quantity.fromDecimal(quantity),
    physicalReferences,
  });
}

function unitSubject(unitId = "unit-1", physicalReferences = []) {
  return WarrantySubject.unit({
    sellableId: SellableId.from("sellable-1"),
    unitId: UnitId.from(unitId),
    physicalReferences,
  });
}

function sourceFact(overrides = {}) {
  return GrantSourceFact.create({
    producer: "billing",
    factKind: "product-delivery",
    factId: "fact-1",
    sourceDocumentId: "doc-1",
    sourceLineId: "line-1",
    ...overrides,
  });
}

function grantInput(overrides = {}) {
  return {
    id: GrantId.from("grant-1"),
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: CounterpartyId.from("counterparty-1"),
    snapshot: policySnapshot("quantity"),
    origin: "billing",
    recordedAt: new Date("2026-05-01T10:00:00.000Z"),
    sourceFact: sourceFact(),
    ...overrides,
  };
}

test("WarrantySubject validates quantity and unit subjects with opaque physical references", () => {
  const references = [PhysicalReference.from({ type: "serial", value: "  A-1  " })];
  const quantity = quantitySubject("2.50", references);
  references.length = 0;

  assert.equal(quantity.kind, "quantity");
  assert.equal(quantity.sellableId.value, "sellable-1");
  assert.equal(quantity.quantity.toDecimal(), "2.50");
  assert.equal(quantity.unitId, undefined);
  assert.equal(quantity.physicalReferences.length, 1);
  assert.equal(quantity.physicalReferences[0].value, "  A-1  ");
  assert.equal(Object.isFrozen(quantity), true);
  assert.equal(Object.isFrozen(quantity.physicalReferences), true);

  const unit = unitSubject("unit-9", [
    PhysicalReference.from({ type: "serial", value: "not-necessarily-serial" }),
  ]);
  assert.equal(unit.kind, "unit");
  assert.equal(unit.unitId.value, "unit-9");
  assert.equal(unit.quantity.isOne, true);
  assert.equal(unit.quantity.toDecimal(), "1");
  assert.equal(unit.physicalReferences[0].type, "serial");
  assert.equal(Object.isFrozen(unit), true);

  assert.throws(
    () =>
      WarrantySubject.quantity({
        sellableId: SellableId.from("sellable-1"),
        quantity: Quantity.fromDecimal("2"),
        physicalReferences: [{}],
      }),
    (error) => error instanceof GrantError && error.name === "InvalidGrantSubjectError",
  );
  assert.throws(
    () =>
      WarrantySubject.unit({
        sellableId: SellableId.from("sellable-1"),
        unitId: "unit-1",
      }),
    (error) => error instanceof GrantError && error.name === "InvalidGrantSubjectError",
  );
  assert.throws(
    () =>
      WarrantySubject.quantity({
        sellableId: SellableId.from("sellable-1"),
        quantity: "2",
      }),
    (error) => error instanceof GrantError && error.name === "InvalidGrantSubjectError",
  );
});

test("WarrantyGrant keeps issued and received grants independent on the same unit and freezes snapshots", () => {
  const issued = WarrantyGrant.create(
    grantInput({
      id: GrantId.from("grant-issued"),
      subject: unitSubject("unit-1"),
      snapshot: unitSnapshot("issued"),
      sourceFact: sourceFact({ factKind: "product-delivery", factId: "delivery-1" }),
    }),
  );
  const received = WarrantyGrant.create(
    grantInput({
      id: GrantId.from("grant-received"),
      direction: "received",
      subject: unitSubject("unit-1"),
      snapshot: unitSnapshot("received"),
      sourceFact: sourceFact({ factKind: "goods-receipt", factId: "receipt-1" }),
    }),
  );

  assert.equal(issued.id.value, "grant-issued");
  assert.equal(issued.direction, "issued");
  assert.equal(received.direction, "received");
  assert.equal(issued.subject.unitId.value, "unit-1");
  assert.equal(received.subject.unitId.value, "unit-1");
  assert.notEqual(issued.id.value, received.id.value);
  assert.equal(issued.snapshot.direction, "issued");
  assert.equal(received.snapshot.direction, "received");
  assert.equal(Object.isFrozen(issued), true);
  assert.equal(Object.isFrozen(issued.snapshot), true);
  assert.equal(Object.isFrozen(issued.subject), true);
  assert.equal(Object.isFrozen(issued.counterpartyId), true);
  assert.equal(issued.equals(issued), true);
  assert.equal(issued.equals(received), false);

  const recordedAt = new Date("2026-05-01T10:00:00.000Z");
  const withDates = WarrantyGrant.create(
    grantInput({ id: GrantId.from("grant-dates"), recordedAt }),
  );
  recordedAt.setUTCFullYear(1999);
  assert.equal(withDates.recordedAt.toISOString(), "2026-05-01T10:00:00.000Z");
  const returned = withDates.recordedAt;
  returned.setUTCFullYear(1998);
  assert.equal(withDates.recordedAt.toISOString(), "2026-05-01T10:00:00.000Z");

  const originalPolicy = policy("quantity");
  const frozen = WarrantyPolicySnapshot.capture(originalPolicy, "quantity");
  originalPolicy.revise({ name: "Changed later", term: new Term(24, "month") });
  assert.equal(frozen.name, "Standard 12 months");
  assert.equal(frozen.term.length, 12);

  assert.throws(
    () =>
      WarrantyGrant.create(
        grantInput({
          id: GrantId.from("grant-mismatch"),
          direction: "received",
          snapshot: unitSnapshot("issued"),
          subject: unitSubject("unit-2"),
        }),
      ),
    (error) => error instanceof GrantError && error.name === "InvalidGrantSnapshotError",
  );
});

test("WarrantyGrant keeps pending dates null and derives endsAt from startsAt in UTC", () => {
  const pending = WarrantyGrant.create(grantInput({ id: GrantId.from("grant-pending") }));
  assert.equal(pending.startsOn, "invoice");
  assert.equal(pending.startsAt, undefined);
  assert.equal(pending.endsAt, undefined);
  assert.equal(pending.occurredAt, undefined);

  const snapshot = WarrantyPolicySnapshot.capture(
    policy("quantity", { term: new Term(1, "month") }),
    "quantity",
  );

  const january = WarrantyGrant.create(
    grantInput({
      id: GrantId.from("grant-january"),
      snapshot,
      startsAt: "2024-01-31T00:00:00.000Z",
    }),
  );
  assert.equal(january.startsAt.toISOString(), "2024-01-31T00:00:00.000Z");
  assert.equal(january.endsAt.toISOString(), "2024-02-29T00:00:00.000Z");

  const nonLeap = WarrantyGrant.create(
    grantInput({
      id: GrantId.from("grant-non-leap"),
      snapshot,
      startsAt: new Date("2025-01-31T00:00:00.000Z"),
      endsAt: new Date("2025-02-28T00:00:00.000Z"),
    }),
  );
  assert.equal(nonLeap.endsAt.toISOString(), "2025-02-28T00:00:00.000Z");

  assert.throws(
    () =>
      WarrantyGrant.create(
        grantInput({
          id: GrantId.from("grant-end-without-start"),
          snapshot,
          endsAt: "2025-02-28T00:00:00.000Z",
        }),
      ),
    (error) => error instanceof GrantError && error.name === "InvalidGrantEndsAtError",
  );
  assert.throws(
    () =>
      WarrantyGrant.create(
        grantInput({
          id: GrantId.from("grant-wrong-end"),
          snapshot,
          startsAt: "2025-01-31T00:00:00.000Z",
          endsAt: "2025-03-01T00:00:00.000Z",
        }),
      ),
    (error) => error instanceof GrantError && error.name === "InvalidGrantEndsAtError",
  );
});

test("WarrantyGrant enforces audited manual/import paths, custom snapshots and historical verification", () => {
  const customSnapshot = WarrantyPolicySnapshot.custom({
    name: "Custom 6 months",
    description: "Condiciones puntuales",
    direction: "issued",
    startsOn: "manual",
    term: new Term(6, "month"),
    coverage: new PolicyCoverage({
      description: "Cobertura a medida",
      inclusions: ["Mano de obra"],
      exclusions: [],
    }),
    replacementPolicy: "manual",
    tracking: "quantity",
    actorId: "actor-custom",
    reason: "Acuerdo comercial",
  });
  assert.equal(customSnapshot.policyId, undefined);
  assert.equal(customSnapshot.policyVersion, undefined);
  assert.equal(customSnapshot.customActorId, "actor-custom");
  assert.equal(customSnapshot.customReason, "Acuerdo comercial");
  assert.equal(Object.isFrozen(customSnapshot), true);
  assert.equal(
    WarrantyPolicySnapshot.fromJSON(customSnapshot.toJSON()).equals(customSnapshot),
    true,
  );
  assert.throws(
    () =>
      WarrantyPolicySnapshot.custom({
        name: "Custom",
        direction: "issued",
        startsOn: "manual",
        term: new Term(6, "month"),
        coverage: new PolicyCoverage({ description: "Cobertura" }),
        replacementPolicy: "manual",
        tracking: "quantity",
        actorId: " ",
        reason: "Motivo",
      }),
    (error) => error instanceof PolicyError && error.name === "InvalidPolicySnapshotError",
  );

  const manual = WarrantyGrant.create(
    grantInput({
      id: GrantId.from("grant-manual"),
      origin: "manual",
      snapshot: customSnapshot,
      actorId: "actor-1",
      reason: "Alta manual autorizada",
    }),
  );
  assert.equal(manual.origin, "manual");
  assert.equal(manual.actorId, "actor-1");
  assert.equal(manual.reason, "Alta manual autorizada");
  assert.equal(manual.snapshot.policyId, undefined);

  assert.throws(
    () =>
      WarrantyGrant.create(
        grantInput({
          id: GrantId.from("grant-manual-no-actor"),
          origin: "manual",
          snapshot: policySnapshot("quantity"),
          reason: "Motivo",
        }),
      ),
    (error) => error instanceof GrantError && error.name === "InvalidGrantActorIdError",
  );
  assert.throws(
    () =>
      WarrantyGrant.create(
        grantInput({
          id: GrantId.from("grant-manual-no-reason"),
          origin: "manual",
          snapshot: policySnapshot("quantity"),
          actorId: "actor-1",
        }),
      ),
    (error) => error instanceof GrantError && error.name === "InvalidGrantReasonError",
  );

  assert.throws(
    () =>
      WarrantyGrant.create(
        grantInput({
          id: GrantId.from("grant-billing-no-source"),
          sourceFact: undefined,
        }),
      ),
    (error) => error instanceof GrantError && error.name === "InvalidGrantSourceFactError",
  );

  const importInput = {
    id: GrantId.from("grant-import-verified"),
    origin: "import",
    actorId: "actor-import",
    reason: "Importacion historica",
    sourceFact: sourceFact({ producer: "host-import", factKind: "order", factId: "order-1" }),
    recordedAt: "2026-06-01T00:00:00.000Z",
    occurredAt: "2024-01-15T00:00:00.000Z",
    startsAt: "2024-01-15T00:00:00.000Z",
  };
  assert.throws(
    () => WarrantyGrant.create({ ...grantInput(importInput), historicalState: "expired" }),
    (error) =>
      error instanceof DomainError &&
      error instanceof GrantError &&
      error.name === "GrantHistoricalFactNotVerifiedError",
  );

  const importedExpired = WarrantyGrant.create({
    ...grantInput(importInput),
    historicalState: "expired",
    historicalFactVerified: true,
  });
  assert.equal(importedExpired.origin, "import");
  assert.equal(importedExpired.recordedAt.toISOString(), "2026-06-01T00:00:00.000Z");
  assert.equal(importedExpired.occurredAt.toISOString(), "2024-01-15T00:00:00.000Z");
  assert.equal(importedExpired.startsAt.toISOString(), "2024-01-15T00:00:00.000Z");
  assert.equal(importedExpired.endsAt.toISOString(), "2025-01-15T00:00:00.000Z");
  assert.equal(importedExpired.historicalState, "expired");
  assert.equal(importedExpired.historicalFactVerified, true);

  assert.throws(
    () =>
      WarrantyGrant.create(
        grantInput({
          id: GrantId.from("grant-manual-historical"),
          origin: "manual",
          actorId: "actor-1",
          reason: "Motivo",
          historicalState: "expired",
          historicalFactVerified: true,
        }),
      ),
    (error) => error instanceof GrantError && error.name === "InvalidGrantHistoricalStateError",
  );

  assert.throws(
    () =>
      WarrantyGrant.create(
        grantInput({
          id: GrantId.from("grant-unit-source-mismatch"),
          subject: unitSubject("unit-1"),
          snapshot: unitSnapshot("issued"),
          sourceFact: sourceFact({ unitId: UnitId.from("unit-2") }),
        }),
      ),
    (error) => error instanceof GrantError && error.name === "InvalidGrantSourceFactError",
  );
  assert.throws(
    () =>
      WarrantyGrant.create(
        grantInput({
          id: GrantId.from("grant-quantity-source-unit"),
          sourceFact: sourceFact({ unitId: UnitId.from("unit-1") }),
        }),
      ),
    (error) => error instanceof GrantError && error.name === "InvalidGrantSourceFactError",
  );
});

test("EvidenceReference validates fields and grant evidence rejects duplicates and supports removal", () => {
  assert.deepEqual(EVIDENCE_KINDS, [
    "purchase-proof",
    "photo",
    "video",
    "technical-report",
    "serial-proof",
    "other",
  ]);

  const addedAt = new Date("2026-05-01T10:00:00.000Z");
  const reference = EvidenceReference.create({
    documentId: "doc-1",
    kind: "purchase-proof",
    description: "Factura de compra",
    addedAt,
    actorId: "actor-1",
  });
  addedAt.setUTCFullYear(1999);
  assert.equal(reference.addedAt.toISOString(), "2026-05-01T10:00:00.000Z");
  const returned = reference.addedAt;
  returned.setUTCFullYear(1998);
  assert.equal(reference.addedAt.toISOString(), "2026-05-01T10:00:00.000Z");
  assert.equal(Object.isFrozen(reference), true);
  assert.equal(EvidenceReference.fromJSON(reference.toJSON()).equals(reference), true);

  for (const [input, name] of [
    [
      { documentId: " ", kind: "photo", addedAt, actorId: "actor" },
      "InvalidEvidenceDocumentIdError",
    ],
    [{ documentId: "doc", kind: "unknown", addedAt, actorId: "actor" }, "InvalidEvidenceKindError"],
    [
      { documentId: "doc", kind: "photo", description: "", addedAt, actorId: "actor" },
      "InvalidEvidenceDescriptionError",
    ],
    [
      { documentId: "doc", kind: "photo", addedAt: "not-a-date", actorId: "actor" },
      "InvalidEvidenceAddedAtError",
    ],
    [{ documentId: "doc", kind: "photo", addedAt, actorId: "" }, "InvalidEvidenceActorIdError"],
  ]) {
    assert.throws(
      () => EvidenceReference.create(input),
      (error) => error instanceof EvidenceError && error.name === name,
      name,
    );
  }

  const grant = WarrantyGrant.create(
    grantInput({
      id: GrantId.from("grant-evidence"),
      evidence: [reference],
    }),
  );
  assert.equal(grant.evidence.length, 1);
  assert.equal(Object.isFrozen(grant.evidence), true);

  assert.throws(
    () =>
      WarrantyGrant.create(
        grantInput({
          id: GrantId.from("grant-duplicate-evidence"),
          evidence: [reference, reference],
        }),
      ),
    (error) => error instanceof GrantError && error.name === "DuplicateGrantEvidenceError",
  );

  const second = EvidenceReference.create({
    documentId: "doc-2",
    kind: "photo",
    addedAt: "2026-05-02T10:00:00.000Z",
    actorId: "actor-2",
  });
  const withSecond = grant.addEvidence(second);
  assert.equal(grant.evidence.length, 1);
  assert.equal(withSecond.evidence.length, 2);
  assert.equal(Object.isFrozen(withSecond), true);
  assert.throws(
    () => withSecond.addEvidence(second),
    (error) => error instanceof GrantError && error.name === "DuplicateGrantEvidenceError",
  );

  const removed = withSecond.removeEvidence("doc-1");
  assert.equal(removed.evidence.length, 1);
  assert.equal(removed.evidence[0].documentId, "doc-2");
  assert.equal(withSecond.evidence.length, 2);
  assert.throws(
    () => removed.removeEvidence("doc-1"),
    (error) => error instanceof GrantError && error.name === "GrantEvidenceNotFoundError",
  );
});
