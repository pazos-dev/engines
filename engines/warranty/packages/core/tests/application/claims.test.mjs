import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimApplicationError,
  ClaimCommands,
  ClaimError,
  ClaimId,
  ClaimQueries,
  CompanyScope,
  GrantCommands,
  GrantQueries,
  IdempotencyError,
  InMemoryWarrantyPolicyStore,
  PolicyCommands,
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

function fixedClock(iso = "2026-03-10T10:00:00.000Z") {
  const instant = new Date(iso);
  return { now: () => new Date(instant.getTime()) };
}

function mutableClock(iso = "2026-03-10T10:00:00.000Z") {
  let current = new Date(iso);
  return {
    now: () => new Date(current.getTime()),
    advanceTo(nextIso) {
      current = new Date(nextIso);
    },
  };
}

function setup(companyId = "company-a", claimClock = fixedClock()) {
  const scope = new CompanyScope(companyId, "scope-actor");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const policies = new PolicyCommands(store, { idGenerator: createIds("policy") });
  const grants = new GrantCommands(store, {
    idGenerator: createIds("grant"),
    clock: fixedClock("2026-01-01T00:00:00.000Z"),
  });
  const claims = new ClaimCommands(store, {
    idGenerator: createIds("claim"),
    clock: claimClock,
  });
  return {
    scope,
    store,
    policies,
    grants,
    claims,
    grantQueries: new GrantQueries(store),
    claimQueries: new ClaimQueries(store),
  };
}

function policyInput(overrides = {}) {
  return {
    name: "Standard 1 month",
    description: "Cobertura base",
    direction: "issued",
    startsOn: "manual",
    term: { length: 1, unit: "month" },
    coverage: {
      description: "Falla mecanica cubierta",
      inclusions: ["Repuesto"],
      exclusions: ["Golpe"],
    },
    replacementPolicy: "remaining",
    ...overrides,
  };
}

function quantitySubject(quantity = "5", overrides = {}) {
  return { kind: "quantity", sellableId: "sellable-1", quantity, ...overrides };
}

function unitSubject(unitId = "unit-1") {
  return { kind: "unit", sellableId: "sellable-1", unitId, physicalReferences: [] };
}

async function createActiveGrant(
  ctx,
  {
    id = "grant-1",
    policyId = "policy-1",
    tracking = "quantity",
    subject = quantitySubject(),
    counterpartyId = "counterparty-1",
    startsAt = "2026-03-01T00:00:00.000Z",
    startsOn = "manual",
    recordedAt = "2026-01-01T00:00:00.000Z",
  } = {},
) {
  await ctx.policies.createPolicy(policyInput({ id: policyId, startsOn }));
  await ctx.policies.createPolicySnapshot({ policyId, tracking });
  return ctx.grants.registerManualGrant({
    id,
    direction: "issued",
    subject,
    counterpartyId,
    snapshot: { source: "policy", policyId, policyVersion: 1, tracking },
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: `manual-${id}`,
    recordedAt,
    startsAt,
  });
}

function evidenceInput(overrides = {}) {
  return {
    documentId: "doc-claim-1",
    kind: "purchase-proof",
    description: "Factura",
    addedAt: "2026-03-09T10:00:00.000Z",
    actorId: "actor-evidence",
    ...overrides,
  };
}

function openInput(grantId, overrides = {}) {
  return {
    grantId,
    counterpartyId: "counterparty-1",
    quantity: "2.50",
    description: "Falla de motor",
    evidence: [evidenceInput()],
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    idempotencyKey: "claim-open-1",
    ...overrides,
  };
}

test("openClaim validates active coverage, quantity bounds and returns flat DTOs idempotently", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const input = openInput(grant.id);
  const claim = await ctx.claims.openClaim(input);

  assert.equal(claim.id, "claim-1");
  assert.equal(claim.grantId, grant.id);
  assert.equal(claim.counterpartyId, "counterparty-1");
  assert.equal(claim.quantity, "2.50");
  assert.equal(claim.description, "Falla de motor");
  assert.equal(claim.status, "open");
  assert.equal(claim.version, 1);
  assert.equal(claim.actorId, "actor-open");
  assert.equal(claim.openedAt, "2026-03-10T10:00:00.000Z");
  assert.equal(claim.closedAt, undefined);
  assert.equal(claim.evidence.length, 1);
  assert.equal(claim.evidence[0].documentId, "doc-claim-1");
  assert.equal(claim.history.length, 0);
  assert.equal("companyId" in claim, false);
  assert.equal(Object.getPrototypeOf(claim), Object.prototype);

  const replay = await ctx.claims.openClaim(input);
  assert.deepEqual(replay, claim);
  assert.equal((await ctx.claimQueries.listClaims()).length, 1);

  await assert.rejects(
    () => ctx.claims.openClaim({ ...input, description: "Otro motivo" }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );

  await assert.rejects(
    () =>
      ctx.claims.openClaim({
        ...input,
        quantity: "5.01",
        idempotencyKey: "too-much",
      }),
    (error) =>
      error instanceof ClaimApplicationError && error.name === "ClaimInsufficientCoverageError",
  );
  const exact = await ctx.claims.openClaim({
    ...input,
    quantity: "5",
    idempotencyKey: "exact-amount",
  });
  assert.equal(exact.quantity, "5");

  const missingGrant = await openInput("missing-grant", { idempotencyKey: "missing-grant-key" });
  await assert.rejects(
    () => ctx.claims.openClaim(missingGrant),
    (error) => error instanceof ClaimApplicationError && error.name === "ClaimGrantNotFoundError",
  );

  // El rechazo no deja clave idempotente: el mismo key puede reintentarse corregido.
  const retried = await ctx.claims.openClaim({
    ...input,
    quantity: "1",
    idempotencyKey: "too-much",
  });
  assert.equal(retried.quantity, "1");
});

test("openClaim rejects pending, expired without authorization and cancelled grants; late auth works", async () => {
  const ctx = setup();
  const pendingGrant = await ctx.grants
    .registerManualGrant({
      id: "grant-pending",
      direction: "issued",
      subject: quantitySubject(),
      counterpartyId: "counterparty-1",
      snapshot: {
        source: "policy",
        policyId: "missing-policy",
        policyVersion: 1,
        tracking: "quantity",
      },
      actorId: "actor",
      reason: "pending",
      idempotencyKey: "pending-bad",
    })
    .catch(() => null);
  assert.equal(pendingGrant, null);

  await ctx.policies.createPolicy(policyInput({ id: "policy-pending" }));
  await ctx.policies.createPolicySnapshot({ policyId: "policy-pending", tracking: "quantity" });
  await ctx.grants.registerManualGrant({
    id: "grant-pending",
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: {
      source: "policy",
      policyId: "policy-pending",
      policyVersion: 1,
      tracking: "quantity",
    },
    actorId: "actor",
    reason: "pending",
    idempotencyKey: "pending-key",
  });
  await assert.rejects(
    () => ctx.claims.openClaim(openInput("grant-pending", { idempotencyKey: "open-pending" })),
    (error) => error instanceof ClaimApplicationError && error.name === "ClaimGrantNotActiveError",
  );

  const expired = await createActiveGrant(ctx, {
    id: "grant-expired",
    policyId: "policy-expired",
    startsAt: "2026-01-01T00:00:00.000Z",
  });
  const expiredAt = "2026-03-10T10:00:00.000Z";
  await assert.rejects(
    () =>
      ctx.claims.openClaim(
        openInput(expired.id, {
          openedAt: expiredAt,
          idempotencyKey: "open-expired-no-auth",
        }),
      ),
    (error) =>
      error instanceof ClaimApplicationError &&
      error.name === "ClaimExternalAuthorizationRequiredError",
  );
  await assert.rejects(
    () =>
      ctx.claims.openClaim(
        openInput(expired.id, {
          openedAt: expiredAt,
          externalAuthorization: {
            reference: "auth-1",
            reason: "Excepcion",
            evidenceDocumentId: "doc-missing",
          },
          idempotencyKey: "open-expired-bad-evidence",
        }),
      ),
    (error) =>
      error instanceof ClaimError && error.name === "ClaimAuthorizationEvidenceNotFoundError",
  );
  const late = await ctx.claims.openClaim(
    openInput(expired.id, {
      openedAt: expiredAt,
      externalAuthorization: {
        reference: "auth-1",
        reason: "Excepcion autorizada",
        evidenceDocumentId: "doc-claim-1",
      },
      idempotencyKey: "open-expired-auth",
    }),
  );
  assert.equal(late.openedAt, expiredAt);
  assert.equal(late.externalAuthorization.reference, "auth-1");
  assert.equal(late.externalAuthorization.evidenceDocumentId, "doc-claim-1");
  assert.equal(late.status, "open");

  const cancelled = await createActiveGrant(ctx, {
    id: "grant-cancelled",
    policyId: "policy-cancelled",
  });
  await ctx.grants.cancelGrant({
    grantId: cancelled.id,
    actorId: "actor-cancel",
    reason: "Anulada",
    idempotencyKey: "cancel-grant",
    recordedAt: "2026-01-02T00:00:00.000Z",
  });
  await assert.rejects(
    () =>
      ctx.claims.openClaim(
        openInput(cancelled.id, {
          openedAt: "2026-01-15T00:00:00.000Z",
          externalAuthorization: {
            reference: "auth-c",
            reason: "No permite anulada",
            evidenceDocumentId: "doc-claim-1",
          },
          idempotencyKey: "open-cancelled-auth",
        }),
      ),
    (error) => error instanceof ClaimApplicationError && error.name === "ClaimGrantCancelledError",
  );
});

test("openClaim enforces partial invoice coverage, unit quantity and keeps transitions valid after expiry", async () => {
  const ctx = setup();
  await ctx.policies.createPolicy(policyInput({ id: "policy-invoice", startsOn: "invoice" }));
  await ctx.policies.createPolicySnapshot({ policyId: "policy-invoice", tracking: "quantity" });
  const invoiceGrant = await ctx.grants.registerGrant({
    direction: "issued",
    subject: quantitySubject("5"),
    counterpartyId: "counterparty-1",
    snapshot: {
      source: "policy",
      policyId: "policy-invoice",
      policyVersion: 1,
      tracking: "quantity",
    },
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-invoice-1",
      sourceDocumentId: "doc-invoice",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  await ctx.grants.activateFromInvoiceFact({
    grantId: invoiceGrant.id,
    factId: "invoice-slice-1",
    sourceDocumentId: "doc-invoice",
    sourceLineId: "line-1",
    occurredAt: "2026-03-01T00:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "3" },
    idempotencyKey: "invoice-slice-key",
    recordedAt: "2026-03-01T01:00:00.000Z",
  });
  await assert.rejects(
    () =>
      ctx.claims.openClaim(
        openInput(invoiceGrant.id, {
          quantity: "3.01",
          openedAt: "2026-03-10T00:00:00.000Z",
          idempotencyKey: "invoice-over",
        }),
      ),
    (error) =>
      error instanceof ClaimApplicationError && error.name === "ClaimInsufficientCoverageError",
  );
  const partial = await ctx.claims.openClaim(
    openInput(invoiceGrant.id, {
      quantity: "3",
      openedAt: "2026-03-10T00:00:00.000Z",
      idempotencyKey: "invoice-ok",
    }),
  );
  assert.equal(partial.quantity, "3");

  const unitGrant = await createActiveGrant(ctx, {
    id: "grant-unit",
    policyId: "policy-unit",
    tracking: "unit",
    subject: unitSubject("unit-1"),
  });
  await assert.rejects(
    () =>
      ctx.claims.openClaim(
        openInput(unitGrant.id, {
          quantity: "2",
          openedAt: "2026-03-10T00:00:00.000Z",
          idempotencyKey: "unit-over",
        }),
      ),
    (error) => error instanceof ClaimError && error.name === "InvalidClaimQuantityError",
  );
  const unitClaim = await ctx.claims.openClaim(
    openInput(unitGrant.id, {
      quantity: "1",
      openedAt: "2026-03-10T00:00:00.000Z",
      idempotencyKey: "unit-ok",
    }),
  );
  assert.equal(unitClaim.quantity, "1");

  // El reclamo abierto antes del vencimiento sigue su ciclo despues de expirado.
  const afterExpiry = await ctx.claims.startClaimReview({
    claimId: partial.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: "2026-04-01T00:00:00.000Z",
    idempotencyKey: "late-review",
  });
  assert.equal(afterExpiry.status, "inReview");
  assert.equal(afterExpiry.version, 2);
});

test("transition commands are explicit, idempotent, versioned and reserve coverage on approval", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await ctx.claims.openClaim(openInput(grant.id));
  const beforeBalance = (
    await ctx.grantQueries.getCoverage({
      grantId: grant.id,
      at: "2026-03-10T10:00:00.000Z",
    })
  ).balance;

  const reviewInput = {
    claimId: claim.id,
    expectedVersion: 1,
    actorId: "actor-review",
    reason: "Revisar antecedentes",
    at: "2026-03-11T10:00:00.000Z",
    idempotencyKey: "review-1",
  };
  const reviewed = await ctx.claims.startClaimReview(reviewInput);
  assert.equal(reviewed.status, "inReview");
  assert.equal(reviewed.version, 2);
  assert.equal(reviewed.history.length, 1);
  assert.deepEqual(reviewed.history[0], {
    previousStatus: "open",
    newStatus: "inReview",
    at: "2026-03-11T10:00:00.000Z",
    actorId: "actor-review",
    reason: "Revisar antecedentes",
  });
  assert.deepEqual(await ctx.claims.startClaimReview(reviewInput), reviewed);
  await assert.rejects(
    () => ctx.claims.startClaimReview({ ...reviewInput, actorId: "other-actor" }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );

  const revised = await ctx.claims.reviseResolution({
    claimId: claim.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Aprobado por reparacion",
    lines: [{ kind: "repair", quantity: "2.50" }],
    recordedAt: "2026-03-11T11:00:00.000Z",
    idempotencyKey: "resolution-1",
  });
  assert.equal(revised.revision, 1);
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).version, 3);

  await assert.rejects(
    () =>
      ctx.claims.approveClaim({
        claimId: claim.id,
        expectedVersion: 1,
        actorId: "actor-approve",
        idempotencyKey: "stale-approve",
      }),
    (error) => error instanceof ClaimApplicationError && error.name === "ClaimVersionConflictError",
  );
  // La clave rechazada se libera y puede reintentarse con la version correcta.
  const approved = await ctx.claims.approveClaim({
    claimId: claim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    idempotencyKey: "stale-approve",
  });
  assert.equal(approved.status, "approved");
  assert.equal(approved.version, 4);
  assert.equal(approved.closedAt, undefined);
  const reservedBalance = (
    await ctx.grantQueries.getCoverage({
      grantId: grant.id,
      at: "2026-03-10T10:00:00.000Z",
    })
  ).balance;
  assert.deepEqual(reservedBalance, {
    granted: beforeBalance.granted,
    pending: beforeBalance.pending,
    reserved: "2.50",
    transferred: "0",
    terminated: "0",
    available: "2.50",
  });

  await assert.rejects(
    () =>
      ctx.claims.rejectClaim({
        claimId: claim.id,
        expectedVersion: 4,
        actorId: "actor-reject",
        idempotencyKey: "reject-approved",
      }),
    (error) => error instanceof ClaimError && error.name === "InvalidClaimTransitionError",
  );

  const cancelled = await ctx.claims.cancelClaim({
    claimId: claim.id,
    expectedVersion: 4,
    actorId: "actor-cancel",
    reason: "Desistimiento",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "cancel-approved",
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.version, 5);
  assert.equal(cancelled.closedAt, "2026-03-12T10:00:00.000Z");

  const afterBalance = (
    await ctx.grantQueries.getCoverage({
      grantId: grant.id,
      at: "2026-03-12T10:00:00.000Z",
    })
  ).balance;
  assert.deepEqual(afterBalance, beforeBalance);
  const historicalBalance = (
    await ctx.grantQueries.getCoverage({
      grantId: grant.id,
      at: "2026-03-10T10:00:00.000Z",
    })
  ).balance;
  assert.equal(historicalBalance.reserved, "2.50");

  const second = await ctx.claims.openClaim({
    ...openInput(grant.id, { idempotencyKey: "second-open", id: "claim-second" }),
  });
  const secondReview = await ctx.claims.startClaimReview({
    claimId: second.id,
    expectedVersion: 1,
    actorId: "actor-review",
    idempotencyKey: "second-review",
  });
  await ctx.claims.reviseResolution({
    claimId: secondReview.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Sin cobertura",
    lines: [{ kind: "reject", quantity: "2.50", description: "Fuera de cobertura" }],
    idempotencyKey: "second-resolution",
  });
  const rejected = await ctx.claims.rejectClaim({
    claimId: secondReview.id,
    expectedVersion: 3,
    actorId: "actor-reject",
    reason: "Fuera de cobertura",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "second-reject",
  });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.closedAt, "2026-03-12T10:00:00.000Z");
});

test("claim evidence commands keep add/remove history, reject duplicates and preserve audit", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await ctx.claims.openClaim(openInput(grant.id));

  const withEvidence = await ctx.claims.addClaimEvidence({
    claimId: claim.id,
    expectedVersion: 1,
    documentId: "doc-claim-2",
    kind: "photo",
    description: "Foto del dano",
    addedAt: "2026-03-11T09:00:00.000Z",
    actorId: "actor-add",
    idempotencyKey: "add-evidence-1",
  });
  assert.equal(withEvidence.version, 2);
  assert.deepEqual(
    withEvidence.evidence.map((item) => item.documentId),
    ["doc-claim-1", "doc-claim-2"],
  );
  const replay = await ctx.claims.addClaimEvidence({
    claimId: claim.id,
    expectedVersion: 1,
    documentId: "doc-claim-2",
    kind: "photo",
    description: "Foto del dano",
    addedAt: "2026-03-11T09:00:00.000Z",
    actorId: "actor-add",
    idempotencyKey: "add-evidence-1",
  });
  assert.deepEqual(replay, withEvidence);

  await assert.rejects(
    () =>
      ctx.claims.addClaimEvidence({
        claimId: claim.id,
        expectedVersion: 2,
        documentId: "doc-claim-2",
        kind: "photo",
        actorId: "actor-add",
        idempotencyKey: "add-evidence-dup",
      }),
    (error) => error instanceof ClaimError && error.name === "DuplicateClaimEvidenceError",
  );

  const removed = await ctx.claims.removeClaimEvidence({
    claimId: claim.id,
    expectedVersion: 2,
    documentId: "doc-claim-1",
    actorId: "actor-remove",
    reason: "Documento incorrecto",
    removedAt: "2026-03-12T09:00:00.000Z",
    idempotencyKey: "remove-evidence-1",
  });
  assert.equal(removed.version, 3);
  assert.deepEqual(
    removed.evidence.map((item) => item.documentId),
    ["doc-claim-2"],
  );
  await assert.rejects(
    () =>
      ctx.claims.removeClaimEvidence({
        claimId: claim.id,
        expectedVersion: 3,
        documentId: "doc-claim-1",
        actorId: "actor-remove",
        reason: "Otra vez",
        idempotencyKey: "remove-evidence-twice",
      }),
    (error) => error instanceof ClaimError && error.name === "ClaimEvidenceNotFoundError",
  );
  await assert.rejects(
    () =>
      ctx.claims.addClaimEvidence({
        claimId: claim.id,
        expectedVersion: 3,
        documentId: "doc-claim-1",
        kind: "photo",
        actorId: "actor-add",
        idempotencyKey: "re-add-removed",
      }),
    (error) => error instanceof ClaimError && error.name === "DuplicateClaimEvidenceError",
  );
  await assert.rejects(
    () =>
      ctx.claims.removeClaimEvidence({
        claimId: claim.id,
        expectedVersion: 3,
        documentId: "doc-claim-2",
        actorId: "actor-remove",
        reason: " ",
        idempotencyKey: "remove-no-reason",
      }),
    (error) => error instanceof ClaimError && error.name === "InvalidClaimReasonError",
  );

  const history = await ctx.claimQueries.getClaimHistory(claim.id);
  assert.equal(history.claimId, claim.id);
  assert.deepEqual(
    history.entries.map((entry) => [entry.kind, entry.at]),
    [
      ["evidence-added", "2026-03-09T10:00:00.000Z"],
      ["evidence-added", "2026-03-11T09:00:00.000Z"],
      ["evidence-removed", "2026-03-12T09:00:00.000Z"],
    ],
  );
  assert.equal(history.entries[1].evidence.description, "Foto del dano");
  assert.equal(history.entries[2].actorId, "actor-remove");
  assert.equal(history.entries[2].reason, "Documento incorrecto");
  assert.equal(await ctx.claimQueries.getClaimHistory("missing"), null);
});

test("claim queries filter with stable order, pagination and full ordered history", async () => {
  const ctx = setup();
  const firstGrant = await createActiveGrant(ctx, { id: "grant-1", policyId: "policy-1" });
  const secondGrant = await createActiveGrant(ctx, {
    id: "grant-2",
    policyId: "policy-2",
    counterpartyId: "counterparty-other",
  });
  const a = await ctx.claims.openClaim(
    openInput(firstGrant.id, {
      id: "claim-b",
      openedAt: "2026-03-10T10:00:00.000Z",
      idempotencyKey: "open-b",
    }),
  );
  const b = await ctx.claims.openClaim(
    openInput(secondGrant.id, {
      id: "claim-a",
      openedAt: "2026-03-10T10:00:00.000Z",
      counterpartyId: "counterparty-other",
      idempotencyKey: "open-a",
    }),
  );
  const c = await ctx.claims.openClaim(
    openInput(firstGrant.id, {
      id: "claim-c",
      openedAt: "2026-03-09T10:00:00.000Z",
      relatedClaimId: a.id,
      idempotencyKey: "open-c",
    }),
  );
  await ctx.claims.startClaimReview({
    claimId: a.id,
    expectedVersion: 1,
    actorId: "actor",
    idempotencyKey: "review-b",
  });

  assert.equal(await ctx.claimQueries.getClaim("missing"), null);
  assert.deepEqual(
    (await ctx.claimQueries.listClaims()).map((claim) => claim.id),
    ["claim-c", "claim-a", "claim-b"],
  );
  assert.deepEqual(
    (await ctx.claimQueries.listClaims({ grantId: firstGrant.id })).map((claim) => claim.id),
    ["claim-c", "claim-b"],
  );
  assert.deepEqual(
    (await ctx.claimQueries.listClaims({ status: "inReview" })).map((claim) => claim.id),
    ["claim-b"],
  );
  assert.deepEqual(
    (await ctx.claimQueries.listClaims({ counterpartyId: "counterparty-other" })).map(
      (claim) => claim.id,
    ),
    ["claim-a"],
  );
  assert.deepEqual(
    (
      await ctx.claimQueries.listClaims({
        openedAtFrom: "2026-03-10T10:00:00.000Z",
        openedAtTo: "2026-03-10T10:00:00.000Z",
      })
    ).map((claim) => claim.id),
    ["claim-a", "claim-b"],
  );
  assert.deepEqual(
    (await ctx.claimQueries.listClaims({ relatedClaimId: a.id })).map((claim) => claim.id),
    ["claim-c"],
  );
  assert.deepEqual(
    (await ctx.claimQueries.listClaims({ limit: 1, offset: 1 })).map((claim) => claim.id),
    ["claim-a"],
  );
  await assert.rejects(
    () => ctx.claimQueries.listClaims({ openedAtFrom: "bad" }),
    (error) => error instanceof ClaimApplicationError && error.name === "InvalidClaimQueryError",
  );
  await assert.rejects(
    () => ctx.claimQueries.listClaims({ limit: 0 }),
    (error) => error instanceof ClaimApplicationError && error.name === "InvalidClaimQueryError",
  );

  const history = await ctx.claimQueries.getClaimHistory(a.id);
  assert.deepEqual(
    history.entries.map((entry) => [entry.kind, entry.at]),
    [
      ["evidence-added", "2026-03-09T10:00:00.000Z"],
      ["transition", "2026-03-10T10:00:00.000Z"],
    ],
  );
  assert.equal(history.entries[1].previousStatus, "open");
  assert.equal(history.entries[1].newStatus, "inReview");
  assert.equal(b.id, "claim-a");
  assert.equal(c.relatedClaimId, a.id);
});

test("claim commands rollback releases idempotency keys and validation errors", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  let failedId;
  await assert.rejects(
    ctx.store.run(ctx.scope, async () => {
      const claim = await ctx.claims.openClaim(openInput(grant.id, { id: "rolled-back" }));
      failedId = claim.id;
      throw new Error("force claim rollback");
    }),
    /force claim rollback/,
  );
  assert.equal(await ctx.claimQueries.getClaim(failedId), null);
  const retried = await ctx.claims.openClaim(openInput(grant.id, { id: "rolled-back" }));
  assert.equal(retried.id, "rolled-back");

  for (const overrides of [
    { actorId: " " },
    { idempotencyKey: " " },
    { description: "" },
    { quantity: "0" },
  ]) {
    await assert.rejects(
      () =>
        ctx.claims.openClaim(
          openInput(grant.id, {
            ...overrides,
            idempotencyKey: overrides.idempotencyKey ?? "invalid-open-key",
          }),
        ),
      (error) => error instanceof Error,
    );
  }
  await assert.rejects(
    () =>
      ctx.claims.addClaimEvidence({
        claimId: retried.id,
        expectedVersion: 1,
        documentId: "doc-new",
        kind: "photo",
        actorId: " ",
        idempotencyKey: "bad-evidence-actor",
      }),
    (error) => error instanceof ClaimError && error.name === "InvalidClaimActorIdError",
  );
});

test("openClaim idempotency covers evidence audit metadata and later grant cancellation", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, { id: "grant-audit", policyId: "policy-audit" });
  const base = openInput(grant.id, { id: "claim-audit", idempotencyKey: "audit-key" });
  const first = await ctx.claims.openClaim(base);
  assert.equal(first.evidence[0].addedAt, "2026-03-09T10:00:00.000Z");

  await assert.rejects(
    () =>
      ctx.claims.openClaim({
        ...base,
        evidence: [evidenceInput({ addedAt: "2026-03-09T11:00:00.000Z" })],
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
  await assert.rejects(
    () =>
      ctx.claims.openClaim({
        ...base,
        evidence: [evidenceInput({ actorId: "other-actor" })],
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
});

test("openClaim fingerprint uses raw evidence input so omitted dates replay across clock advances", async () => {
  const clock = mutableClock("2026-03-10T10:00:00.000Z");
  const ctx = setup("company-a", clock);
  const grant = await createActiveGrant(ctx);
  const rawEvidence = {
    documentId: "doc-raw",
    kind: "photo",
    description: "Foto sin fecha",
  };
  const input = {
    id: "claim-raw-clock",
    grantId: grant.id,
    counterpartyId: "counterparty-1",
    quantity: "2.50",
    description: "Falla de motor",
    evidence: [rawEvidence],
    actorId: "actor-open",
    idempotencyKey: "raw-clock-key",
  };
  const first = await ctx.claims.openClaim(input);
  assert.equal(first.openedAt, "2026-03-10T10:00:00.000Z");
  assert.equal(first.evidence[0].addedAt, "2026-03-10T10:00:00.000Z");
  assert.equal(first.evidence[0].actorId, "actor-open");

  clock.advanceTo("2026-03-10T12:30:00.000Z");
  const replay = await ctx.claims.openClaim(input);
  assert.deepEqual(replay, first);
  assert.equal((await ctx.claimQueries.listClaims()).length, 1);

  await assert.rejects(
    () =>
      ctx.claims.openClaim({
        ...input,
        evidence: [{ ...rawEvidence, addedAt: "2026-03-10T10:00:00.000Z" }],
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
  await assert.rejects(
    () =>
      ctx.claims.openClaim({
        ...input,
        evidence: [{ ...rawEvidence, actorId: "other-actor" }],
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );

  const invalidKey = "raw-invalid-key";
  await assert.rejects(
    () =>
      ctx.claims.openClaim({
        ...input,
        id: "claim-raw-invalid",
        evidence: [{ ...rawEvidence, addedAt: "not-an-instant" }],
        idempotencyKey: invalidKey,
      }),
    (error) => error instanceof Error && error.name === "InvalidEvidenceAddedAtError",
  );
  await assert.rejects(
    () =>
      ctx.claims.openClaim({
        ...input,
        id: "claim-raw-duplicate",
        evidence: [rawEvidence, rawEvidence],
        idempotencyKey: "raw-duplicate-key",
      }),
    (error) => error instanceof Error && error.name === "DuplicateClaimEvidenceError",
  );
  const recovered = await ctx.claims.openClaim({
    ...input,
    id: "claim-raw-invalid",
    idempotencyKey: invalidKey,
  });
  assert.equal(recovered.id, "claim-raw-invalid");
});

test("openClaim requires a matching grant counterparty unless externally authorized", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  await assert.rejects(
    () =>
      ctx.claims.openClaim(
        openInput(grant.id, {
          id: "claim-mismatch",
          counterpartyId: "counterparty-other",
          idempotencyKey: "mismatch-no-auth",
        }),
      ),
    (error) => {
      assert.equal(error instanceof ClaimApplicationError, true);
      assert.equal(error.name, "ClaimCounterpartyMismatchError");
      assert.match(error.message, /counterparty-other/);
      assert.match(error.message, /counterparty-1/);
      assert.match(error.message, new RegExp(grant.id));
      return true;
    },
  );
  assert.equal(await ctx.claimQueries.getClaim("claim-mismatch"), null);

  const authorized = await ctx.claims.openClaim(
    openInput(grant.id, {
      id: "claim-mismatch-auth",
      counterpartyId: "counterparty-other",
      externalAuthorization: {
        reference: "host-auth-mismatch",
        reason: "Titular distinto autorizado",
        evidenceDocumentId: "doc-claim-1",
      },
      idempotencyKey: "mismatch-auth",
    }),
  );
  assert.equal(authorized.counterpartyId, "counterparty-other");
  assert.deepEqual(authorized.externalAuthorization, {
    reference: "host-auth-mismatch",
    reason: "Titular distinto autorizado",
    evidenceDocumentId: "doc-claim-1",
  });

  const matching = await ctx.claims.openClaim(
    openInput(grant.id, {
      id: "claim-match",
      counterpartyId: "counterparty-1",
      idempotencyKey: "match-no-auth",
    }),
  );
  assert.equal(matching.counterpartyId, "counterparty-1");
  assert.equal(matching.externalAuthorization, undefined);
});

test("authorized late claims use historical invoiced coverage across expired invoice blocks", async () => {
  const ctx = setup();
  await ctx.policies.createPolicy(
    policyInput({
      id: "policy-history",
      startsOn: "invoice",
      term: { length: 1, unit: "month" },
    }),
  );
  await ctx.policies.createPolicySnapshot({ policyId: "policy-history", tracking: "quantity" });

  async function invoiceGrantWithSlices({ grantId, factId, slices }) {
    const grant = await ctx.grants.registerGrant({
      id: grantId,
      direction: "issued",
      subject: quantitySubject("10"),
      counterpartyId: "counterparty-1",
      snapshot: {
        source: "policy",
        policyId: "policy-history",
        policyVersion: 1,
        tracking: "quantity",
      },
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId,
        sourceDocumentId: `doc-${factId}`,
        sourceLineId: `line-${factId}`,
      },
      recordedAt: "2026-01-01T00:00:00.000Z",
    });
    for (const slice of slices) {
      await ctx.grants.activateFromInvoiceFact({
        grantId: grant.id,
        factId: slice.factId,
        sourceDocumentId: `doc-${slice.factId}`,
        sourceLineId: `line-${slice.factId}`,
        occurredAt: slice.occurredAt,
        slice: { kind: "quantity", sellableId: "sellable-1", quantity: slice.quantity },
        idempotencyKey: `activate-${slice.factId}`,
        recordedAt: slice.recordedAt,
      });
    }
    return grant;
  }

  const grant = await invoiceGrantWithSlices({
    grantId: "grant-history",
    factId: "fact-history",
    slices: [
      {
        factId: "slice-4",
        quantity: "4",
        occurredAt: "2026-04-05T00:00:00.000Z",
        recordedAt: "2026-04-05T01:00:00.000Z",
      },
      {
        factId: "slice-6",
        quantity: "6",
        occurredAt: "2026-04-06T00:00:00.000Z",
        recordedAt: "2026-04-06T01:00:00.000Z",
      },
    ],
  });
  const authorization = {
    reference: "host-late-auth",
    reason: "Apertura tardia autorizada",
    evidenceDocumentId: "doc-claim-1",
  };
  const openedAt = "2026-05-10T10:00:00.000Z";
  const accepted = await ctx.claims.openClaim(
    openInput(grant.id, {
      id: "claim-history-10",
      quantity: "10",
      openedAt,
      externalAuthorization: authorization,
      idempotencyKey: "history-10",
    }),
  );
  assert.equal(accepted.quantity, "10");
  await assert.rejects(
    () =>
      ctx.claims.openClaim(
        openInput(grant.id, {
          id: "claim-history-11",
          quantity: "11",
          openedAt,
          externalAuthorization: authorization,
          idempotencyKey: "history-11",
        }),
      ),
    (error) =>
      error instanceof ClaimApplicationError &&
      error.name === "ClaimInsufficientCoverageError" &&
      /available coverage 10/.test(error.message),
  );
  await assert.rejects(
    () =>
      ctx.claims.openClaim(
        openInput(grant.id, {
          id: "claim-history-no-auth",
          quantity: "10",
          openedAt,
          idempotencyKey: "history-no-auth",
        }),
      ),
    (error) =>
      error instanceof ClaimApplicationError &&
      error.name === "ClaimExternalAuthorizationRequiredError",
  );

  const partialGrant = await invoiceGrantWithSlices({
    grantId: "grant-history-partial",
    factId: "fact-history-partial",
    slices: [
      {
        factId: "slice-partial-4",
        quantity: "4",
        occurredAt: "2026-04-05T00:00:00.000Z",
        recordedAt: "2026-04-05T01:00:00.000Z",
      },
    ],
  });
  await assert.rejects(
    () =>
      ctx.claims.openClaim(
        openInput(partialGrant.id, {
          id: "claim-history-partial-5",
          quantity: "5",
          openedAt,
          externalAuthorization: authorization,
          idempotencyKey: "history-partial-5",
        }),
      ),
    (error) =>
      error instanceof ClaimApplicationError &&
      error.name === "ClaimInsufficientCoverageError" &&
      /available coverage 4/.test(error.message),
  );
});

test("getClaimHistory reads claim and full evidence history from one repository snapshot", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await ctx.claims.openClaim(openInput(grant.id, { id: "claim-history-snapshot" }));
  await ctx.claims.addClaimEvidence({
    claimId: claim.id,
    expectedVersion: 1,
    documentId: "doc-claim-2",
    kind: "photo",
    addedAt: "2026-03-11T09:00:00.000Z",
    actorId: "actor-add",
    idempotencyKey: "add-history-snapshot",
  });
  await ctx.claims.removeClaimEvidence({
    claimId: claim.id,
    expectedVersion: 2,
    documentId: "doc-claim-1",
    actorId: "actor-remove",
    reason: "Documento incorrecto",
    removedAt: "2026-03-12T09:00:00.000Z",
    idempotencyKey: "remove-history-snapshot",
  });
  const snapshot = await ctx.store.claims.readHistory(ClaimId.from(claim.id));
  assert.notEqual(snapshot, null);
  assert.equal(snapshot.claim.id.value, claim.id);
  assert.deepEqual(
    snapshot.claim.evidence.map((item) => item.documentId),
    ["doc-claim-2"],
  );
  assert.deepEqual(
    snapshot.evidenceHistory.map((entry) => [
      entry.evidence.documentId,
      entry.removedAt?.toISOString() ?? null,
      entry.removedActorId ?? null,
      entry.removalReason ?? null,
    ]),
    [
      ["doc-claim-1", "2026-03-12T09:00:00.000Z", "actor-remove", "Documento incorrecto"],
      ["doc-claim-2", null, null, null],
    ],
  );
  assert.equal(await ctx.store.claims.readHistory(ClaimId.from("missing")), null);

  let reads = 0;
  const snapshotOnlyStore = {
    scope: ctx.scope,
    run: async (_scope, work) => work(),
    claims: {
      readHistory: async (claimId) => {
        reads += 1;
        return claimId.value === claim.id ? snapshot : null;
      },
    },
  };
  const queries = new ClaimQueries(snapshotOnlyStore);
  assert.deepEqual(
    await queries.getClaimHistory(claim.id),
    await ctx.claimQueries.getClaimHistory(claim.id),
  );
  assert.equal(await queries.getClaimHistory("missing"), null);
  assert.equal(reads, 2);
});
