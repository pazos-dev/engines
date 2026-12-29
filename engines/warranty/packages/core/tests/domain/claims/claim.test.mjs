import test from "node:test";
import assert from "node:assert/strict";
import {
  CLAIM_STATUSES,
  CLAIM_TERMINAL_STATUSES,
  CLAIM_TRANSITIONS,
  ClaimError,
  ClaimExternalAuthorization,
  ClaimId,
  ClaimRules,
  ClaimTransition,
  CounterpartyId,
  DomainError,
  EvidenceReference,
  GrantId,
  Quantity,
  WarrantyClaim,
} from "../../../dist/internal.js";

const OPENED_AT = "2026-03-01T10:00:00.000Z";

function evidence(documentId = "doc-1", addedAt = OPENED_AT, actorId = "actor-open") {
  return EvidenceReference.create({
    documentId,
    kind: "purchase-proof",
    description: "Comprobante",
    addedAt,
    actorId,
  });
}

function claimInput(overrides = {}) {
  return {
    id: ClaimId.from("claim-1"),
    grantId: GrantId.from("grant-1"),
    counterpartyId: CounterpartyId.from("counterparty-1"),
    quantity: Quantity.fromDecimal("1.50"),
    description: "Falla de motor",
    evidence: [evidence()],
    actorId: "actor-open",
    openedAt: OPENED_AT,
    ...overrides,
  };
}

function transition(at, actorId = "actor-flow", reason = "decision") {
  return { at, actorId, ...(reason !== undefined ? { reason } : {}) };
}

test("WarrantyClaim validates identity, exact quantity, unit subject quantity and immutability", () => {
  assert.deepEqual(CLAIM_STATUSES, [
    "open",
    "inReview",
    "approved",
    "inExecution",
    "resolved",
    "rejected",
    "cancelled",
  ]);
  assert.deepEqual(CLAIM_TERMINAL_STATUSES, ["resolved", "rejected", "cancelled"]);
  assert.deepEqual(CLAIM_TRANSITIONS.open, ["inReview", "cancelled"]);
  assert.equal(ClaimRules.canTransition("open", "inReview"), true);
  assert.equal(ClaimRules.canTransition("resolved", "open"), false);

  const openedAt = new Date(OPENED_AT);
  const input = claimInput({ openedAt });
  const claim = WarrantyClaim.create(input);
  openedAt.setUTCFullYear(1999);
  assert.equal(claim.openedAt.toISOString(), OPENED_AT);
  const returned = claim.openedAt;
  returned.setUTCFullYear(1998);
  assert.equal(claim.openedAt.toISOString(), OPENED_AT);
  assert.equal(claim.id.value, "claim-1");
  assert.equal(claim.grantId.value, "grant-1");
  assert.equal(claim.counterpartyId.value, "counterparty-1");
  assert.equal(claim.quantity.toDecimal(), "1.50");
  assert.equal(claim.description, "Falla de motor");
  assert.equal(claim.status, "open");
  assert.equal(claim.actorId, "actor-open");
  assert.equal(claim.version, 1);
  assert.equal(claim.closedAt, undefined);
  assert.equal(claim.history.length, 0);
  assert.equal(claim.evidence.length, 1);
  assert.equal(Object.isFrozen(claim), true);
  assert.equal(Object.isFrozen(claim.evidence), true);
  assert.equal(Object.isFrozen(claim.history), true);
  assert.equal(claim.equals(WarrantyClaim.create(claimInput())), true);

  assert.throws(
    () =>
      WarrantyClaim.create(claimInput({ quantity: Quantity.fromDecimal("2"), unitSubject: true })),
    (error) => error instanceof ClaimError && error.name === "InvalidClaimQuantityError",
  );
  assert.equal(
    WarrantyClaim.create(claimInput({ quantity: Quantity.one(), unitSubject: true })).quantity
      .isOne,
    true,
  );

  for (const [overrides, name] of [
    [{ quantity: "0" }, "InvalidClaimQuantityError"],
    [{ quantity: "-1" }, "InvalidClaimQuantityError"],
    [{ quantity: "abc" }, "InvalidClaimQuantityError"],
    [{ description: "  " }, "InvalidClaimDescriptionError"],
    [{ actorId: " " }, "InvalidClaimActorIdError"],
    [{ openedAt: "not-a-date" }, "InvalidClaimOpenedAtError"],
    [{ version: 0 }, "InvalidClaimVersionError"],
    [{ version: 1.5 }, "InvalidClaimVersionError"],
    [{ status: "unknown" }, "InvalidClaimStatusError"],
    [{ id: "claim-1" }, "InvalidClaimIdError"],
    [{ grantId: "grant-1" }, "InvalidClaimGrantIdError"],
    [{ counterpartyId: "party" }, "InvalidClaimCounterpartyIdError"],
    [{ evidence: [evidence(), evidence()] }, "DuplicateClaimEvidenceError"],
    [{ status: "resolved" }, "InvalidClaimClosedAtError"],
    [{ closedAt: OPENED_AT }, "InvalidClaimClosedAtError"],
    [{ relatedClaimId: ClaimId.from("claim-1") }, "InvalidClaimError"],
  ]) {
    assert.throws(
      () => WarrantyClaim.create(claimInput(overrides)),
      (error) => error instanceof DomainError && error instanceof ClaimError && error.name === name,
      name,
    );
  }
});

test("WarrantyClaim enforces the full transition table, version and terminal closedAt", () => {
  const base = WarrantyClaim.create(claimInput());

  const inReview = base.startReview(transition("2026-03-02T10:00:00.000Z"));
  assert.equal(inReview.status, "inReview");
  assert.equal(inReview.version, 2);
  assert.equal(inReview.closedAt, undefined);
  assert.equal(inReview.history.length, 1);
  assert.equal(inReview.history[0].previousStatus, "open");
  assert.equal(inReview.history[0].newStatus, "inReview");
  assert.equal(inReview.history[0].actorId, "actor-flow");
  assert.equal(base.status, "open");
  assert.equal(base.version, 1);

  assert.throws(
    () => base.approve(transition("2026-03-02T10:00:00.000Z")),
    (error) => error instanceof ClaimError && error.name === "InvalidClaimTransitionError",
  );
  assert.throws(
    () => base.reject(transition("2026-03-02T10:00:00.000Z")),
    "reject from open rejected",
  );
  assert.throws(
    () => base.startExecution(transition("2026-03-02T10:00:00.000Z")),
    (error) => error instanceof ClaimError && error.name === "InvalidClaimTransitionError",
  );
  assert.throws(
    () => base.resolve(transition("2026-03-02T10:00:00.000Z")),
    (error) => error instanceof ClaimError && error.name === "InvalidClaimTransitionError",
  );
  assert.throws(
    () => inReview.startExecution(transition("2026-03-03T10:00:00.000Z")),
    (error) => error instanceof ClaimError && error.name === "InvalidClaimTransitionError",
  );

  const approved = inReview.approve(transition("2026-03-03T10:00:00.000Z"));
  assert.equal(approved.status, "approved");
  assert.equal(approved.version, 3);
  assert.equal(approved.history.length, 2);
  assert.throws(
    () => approved.resolve(transition("2026-03-04T10:00:00.000Z")),
    (error) =>
      error instanceof ClaimError &&
      error.name === "ClaimImmediateExecutionConfirmationRequiredError",
  );
  assert.throws(
    () =>
      approved.resolve({
        at: "2026-03-04T10:00:00.000Z",
        actorId: "actor-resolve",
        immediateExecutionConfirmed: false,
      }),
    (error) =>
      error instanceof ClaimError &&
      error.name === "ClaimImmediateExecutionConfirmationRequiredError",
  );
  const immediate = approved.resolve({
    at: "2026-03-04T10:00:00.000Z",
    actorId: "actor-resolve",
    immediateExecutionConfirmed: true,
  });
  assert.equal(immediate.status, "resolved");
  assert.equal(immediate.closedAt.toISOString(), "2026-03-04T10:00:00.000Z");
  assert.equal(immediate.version, 4);

  const inExecution = approved.startExecution(transition("2026-03-05T10:00:00.000Z"));
  assert.equal(inExecution.status, "inExecution");
  assert.equal(inExecution.version, 4);
  assert.throws(
    () => inExecution.cancel(transition("2026-03-06T10:00:00.000Z")),
    (error) => error instanceof ClaimError && error.name === "ClaimCompensationRequiredError",
  );
  assert.throws(
    () =>
      inExecution.cancel({
        ...transition("2026-03-06T10:00:00.000Z"),
        cancellationGuard: { nothingIrreversible: false, pendingReleased: false },
      }),
    (error) => error instanceof ClaimError && error.name === "ClaimCompensationRequiredError",
  );
  const guardedCancel = inExecution.cancel({
    ...transition("2026-03-06T10:00:00.000Z"),
    cancellationGuard: { nothingIrreversible: true, pendingReleased: true },
  });
  assert.equal(guardedCancel.status, "cancelled");
  assert.equal(guardedCancel.closedAt.toISOString(), "2026-03-06T10:00:00.000Z");
  assert.equal(guardedCancel.version, 5);

  const resolved = inExecution.resolve(transition("2026-03-07T10:00:00.000Z"));
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.closedAt.toISOString(), "2026-03-07T10:00:00.000Z");

  const rejected = inReview.reject(transition("2026-03-08T10:00:00.000Z"));
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.closedAt.toISOString(), "2026-03-08T10:00:00.000Z");
  assert.equal(rejected.version, 3);

  const cancelledOpen = base.cancel(transition("2026-03-02T12:00:00.000Z"));
  assert.equal(cancelledOpen.status, "cancelled");
  assert.equal(cancelledOpen.closedAt.toISOString(), "2026-03-02T12:00:00.000Z");
  const cancelledApproved = approved.cancel(transition("2026-03-04T12:00:00.000Z"));
  assert.equal(cancelledApproved.status, "cancelled");

  for (const terminal of [immediate, rejected, cancelledOpen]) {
    const snapshot = {
      status: terminal.status,
      closedAt: terminal.closedAt.toISOString(),
      version: terminal.version,
      history: terminal.history.length,
      evidence: terminal.evidence.length,
    };
    for (const mutation of [
      () => terminal.startReview(transition("2026-03-09T10:00:00.000Z")),
      () => terminal.approve(transition("2026-03-09T10:00:00.000Z")),
      () => terminal.reject(transition("2026-03-09T10:00:00.000Z")),
      () => terminal.startExecution(transition("2026-03-09T10:00:00.000Z")),
      () => terminal.resolve(transition("2026-03-09T10:00:00.000Z")),
      () => terminal.cancel(transition("2026-03-09T10:00:00.000Z")),
      () => terminal.addEvidence(evidence("doc-terminal")),
      () => terminal.removeEvidence("doc-1"),
    ]) {
      assert.throws(
        () => mutation(),
        (error) => error instanceof ClaimError && error.name === "ClaimTerminalStateError",
      );
    }
    assert.equal(terminal.status, snapshot.status);
    assert.equal(terminal.closedAt.toISOString(), snapshot.closedAt);
    assert.equal(terminal.version, snapshot.version);
    assert.equal(terminal.history.length, snapshot.history);
    assert.equal(terminal.evidence.length, snapshot.evidence);
  }
});

test("WarrantyClaim evidence is append/removal audited with versions and rejects duplicates", () => {
  const claim = WarrantyClaim.create(claimInput({ evidence: [evidence("doc-1")] }));
  const second = evidence("doc-2", "2026-03-02T10:00:00.000Z", "actor-evidence");
  const added = claim.addEvidence(second);
  assert.equal(claim.evidence.length, 1);
  assert.equal(added.evidence.length, 2);
  assert.equal(added.version, 2);
  assert.equal(added.history.length, 0);
  assert.equal(Object.isFrozen(added), true);
  assert.throws(
    () => added.addEvidence(second),
    (error) => error instanceof ClaimError && error.name === "DuplicateClaimEvidenceError",
  );

  const removed = added.removeEvidence("doc-1");
  assert.equal(removed.evidence.length, 1);
  assert.equal(removed.evidence[0].documentId, "doc-2");
  assert.equal(removed.version, 3);
  assert.equal(added.evidence.length, 2);
  assert.throws(
    () => removed.removeEvidence("doc-1"),
    (error) => error instanceof ClaimError && error.name === "ClaimEvidenceNotFoundError",
  );
  assert.throws(
    () => removed.addEvidence(second),
    (error) => error instanceof ClaimError && error.name === "DuplicateClaimEvidenceError",
  );
});

test("WarrantyClaim supports audited external authorization on opening and transitions", () => {
  const authorization = ClaimExternalAuthorization.create({
    reference: "auth-2026-001",
    reason: "Excepcion comercial autorizada",
    evidenceDocumentId: "doc-auth",
  });
  const claim = WarrantyClaim.create(
    claimInput({
      evidence: [evidence("doc-auth")],
      externalAuthorization: authorization,
    }),
  );
  assert.equal(claim.externalAuthorization.reference, "auth-2026-001");
  assert.equal(claim.externalAuthorization.reason, "Excepcion comercial autorizada");
  assert.equal(claim.externalAuthorization.evidenceDocumentId, "doc-auth");
  assert.equal(Object.isFrozen(claim.externalAuthorization), true);
  assert.equal(claim.hasEvidence("doc-auth"), true);
  assert.equal(claim.hasEvidence("missing"), false);

  const transitionAuthorization = ClaimExternalAuthorization.create({
    reference: "auth-2026-002",
    reason: "Revision documentada",
    evidenceDocumentId: "doc-auth",
  });
  const reviewed = claim.startReview({
    at: "2026-03-02T10:00:00.000Z",
    actorId: "actor-review",
    externalAuthorization: transitionAuthorization,
  });
  assert.equal(reviewed.history[0].externalAuthorization.reference, "auth-2026-002");
  assert.equal(reviewed.history[0].externalAuthorization.evidenceDocumentId, "doc-auth");
  const entry = ClaimTransition.from({
    previousStatus: "open",
    newStatus: "inReview",
    at: "2026-03-02T10:00:00.000Z",
    actorId: "actor-review",
    externalAuthorization: transitionAuthorization,
  });
  assert.equal(entry.equals(reviewed.history[0]), true);
  assert.throws(
    () =>
      ClaimExternalAuthorization.create({
        reference: " ",
        reason: "Motivo",
        evidenceDocumentId: "doc-auth",
      }),
    (error) =>
      error instanceof ClaimError && error.name === "InvalidClaimExternalAuthorizationError",
  );
});
