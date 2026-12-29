import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimApplicationError,
  ClaimCommands,
  ClaimId,
  ClaimQueries,
  CompanyScope,
  GrantCommands,
  GrantQueries,
  InMemoryWarrantyPolicyStore,
  PolicyCommands,
} from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../dist/index.js";
import { appRole, withDatabase } from "./support/database.mjs";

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

function quantitySubject(quantity = "5") {
  return { kind: "quantity", sellableId: "sellable-1", quantity, physicalReferences: [] };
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

async function rejection(promise) {
  try {
    await promise;
    return { name: "resolved", code: null };
  } catch (error) {
    return {
      name: error instanceof Error ? error.name : "unknown",
      code: typeof error?.code === "string" ? error.code : null,
    };
  }
}

function commandsFor(store) {
  return {
    policies: new PolicyCommands(store, { idGenerator: createIds("pol") }),
    grants: new GrantCommands(store, {
      idGenerator: createIds("gr"),
      clock: fixedClock("2026-01-01T00:00:00.000Z"),
    }),
    claims: new ClaimCommands(store, {
      idGenerator: createIds("claim"),
      clock: fixedClock(),
    }),
    grantQueries: new GrantQueries(store),
    claimQueries: new ClaimQueries(store),
  };
}

async function seedGrant(ctx, overrides = {}) {
  const policyId = overrides.policyId ?? "policy-claims";
  const grantId = overrides.grantId ?? "grant-claims";
  await ctx.policies.createPolicy(policyInput({ id: policyId }));
  await ctx.policies.createPolicySnapshot({ policyId, tracking: "quantity" });
  return ctx.grants.registerManualGrant({
    id: grantId,
    direction: "issued",
    subject: quantitySubject(overrides.quantity ?? "5"),
    counterpartyId: "counterparty-claim",
    snapshot: { source: "policy", policyId, policyVersion: 1, tracking: "quantity" },
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: `manual-${grantId}`,
    recordedAt: "2026-01-01T00:00:00.000Z",
    startsAt: overrides.startsAt ?? "2026-03-01T00:00:00.000Z",
  });
}

async function parityScenario(store) {
  const ctx = commandsFor(store);
  const grant = await seedGrant(ctx);
  const openPayload = {
    id: "claim-main",
    grantId: grant.id,
    counterpartyId: "counterparty-claim",
    quantity: "2.50",
    description: "Falla de motor",
    evidence: [evidenceInput()],
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    idempotencyKey: "open-main",
  };
  const opened = await ctx.claims.openClaim(openPayload);
  const openReplay = await ctx.claims.openClaim(openPayload);
  const openConflict = await rejection(
    ctx.claims.openClaim({ ...openPayload, description: "Otro motivo" }),
  );
  const openExcess = await rejection(
    ctx.claims.openClaim({
      ...openPayload,
      id: "claim-excess",
      quantity: "9",
      idempotencyKey: "open-excess",
    }),
  );

  const review = await ctx.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    reason: "Revisar",
    at: "2026-03-11T10:00:00.000Z",
    idempotencyKey: "review-main",
  });
  const reviewReplay = await ctx.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    reason: "Revisar",
    at: "2026-03-11T10:00:00.000Z",
    idempotencyKey: "review-main",
  });
  const reviewConflict = await rejection(
    ctx.claims.startClaimReview({
      claimId: opened.id,
      expectedVersion: 1,
      actorId: "other-actor",
      reason: "Revisar",
      at: "2026-03-11T10:00:00.000Z",
      idempotencyKey: "review-main",
    }),
  );
  const mainResolution = await ctx.claims.reviseResolution({
    claimId: opened.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Reparacion aprobada",
    lines: [{ kind: "repair", quantity: "2.50" }],
    recordedAt: "2026-03-11T12:00:00.000Z",
    idempotencyKey: "resolution-main",
  });
  const approved = await ctx.claims.approveClaim({
    claimId: opened.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-main",
  });
  const withEvidence = await ctx.claims.addClaimEvidence({
    claimId: opened.id,
    expectedVersion: 4,
    documentId: "doc-claim-2",
    kind: "photo",
    description: "Foto",
    addedAt: "2026-03-13T10:00:00.000Z",
    actorId: "actor-add",
    idempotencyKey: "add-evidence-main",
  });
  const duplicateEvidence = await rejection(
    ctx.claims.addClaimEvidence({
      claimId: opened.id,
      expectedVersion: 5,
      documentId: "doc-claim-2",
      kind: "photo",
      actorId: "actor-add",
      idempotencyKey: "add-evidence-dup",
    }),
  );
  const removedEvidence = await ctx.claims.removeClaimEvidence({
    claimId: opened.id,
    expectedVersion: 5,
    documentId: "doc-claim-1",
    actorId: "actor-remove",
    reason: "Documento equivocado",
    removedAt: "2026-03-14T10:00:00.000Z",
    idempotencyKey: "remove-evidence-main",
  });
  const staleCancel = await rejection(
    ctx.claims.cancelClaim({
      claimId: opened.id,
      expectedVersion: 3,
      actorId: "actor-cancel",
      idempotencyKey: "cancel-stale",
    }),
  );
  const cancelled = await ctx.claims.cancelClaim({
    claimId: opened.id,
    expectedVersion: 6,
    actorId: "actor-cancel",
    reason: "Desistimiento",
    at: "2026-03-15T10:00:00.000Z",
    idempotencyKey: "cancel-main",
  });
  const terminalReview = await rejection(
    ctx.claims.startClaimReview({
      claimId: opened.id,
      expectedVersion: 7,
      actorId: "actor-review",
      idempotencyKey: "review-terminal",
    }),
  );
  const reclaimStaleKey = await ctx.claims
    .startClaimReview({
      claimId: opened.id,
      expectedVersion: 7,
      actorId: "actor-review",
      idempotencyKey: "review-terminal",
    })
    .then(
      () => ({ name: "resolved", code: null }),
      (error) => ({ name: error.name, code: error?.code ?? null }),
    );

  // Rechazo desde inReview y filtro por estado/counterparty/related.
  const second = await ctx.claims.openClaim({
    id: "claim-second",
    grantId: grant.id,
    counterpartyId: "counterparty-other",
    quantity: "1",
    description: "Otra falla",
    evidence: [evidenceInput({ documentId: "doc-second-auth" })],
    externalAuthorization: {
      reference: "host-auth-second",
      reason: "Tercero distinto autorizado",
      evidenceDocumentId: "doc-second-auth",
    },
    actorId: "actor-open-2",
    openedAt: "2026-03-10T12:00:00.000Z",
    idempotencyKey: "open-second",
  });
  const secondReview = await ctx.claims.startClaimReview({
    claimId: second.id,
    expectedVersion: 1,
    actorId: "actor-review",
    idempotencyKey: "review-second",
  });
  await ctx.claims.reviseResolution({
    claimId: secondReview.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Sin cobertura",
    lines: [{ kind: "reject", quantity: "1", description: "Fuera de cobertura" }],
    recordedAt: "2026-03-12T11:00:00.000Z",
    idempotencyKey: "resolution-second",
  });
  const rejected = await ctx.claims.rejectClaim({
    claimId: secondReview.id,
    expectedVersion: 3,
    actorId: "actor-reject",
    reason: "Fuera de cobertura",
    at: "2026-03-12T12:00:00.000Z",
    idempotencyKey: "reject-second",
  });
  const related = await ctx.claims.openClaim({
    id: "claim-related",
    grantId: grant.id,
    counterpartyId: "counterparty-claim",
    quantity: "1",
    description: "Relacionado",
    relatedClaimId: second.id,
    actorId: "actor-open-3",
    openedAt: "2026-03-10T14:00:00.000Z",
    idempotencyKey: "open-related",
  });

  const expiredGrant = await seedGrant(ctx, {
    policyId: "policy-expired",
    grantId: "grant-expired",
    startsAt: "2026-01-01T00:00:00.000Z",
  });
  const expiredNoAuth = await rejection(
    ctx.claims.openClaim({
      id: "claim-expired-no-auth",
      grantId: expiredGrant.id,
      counterpartyId: "counterparty-claim",
      quantity: "1",
      description: "Tarde sin auth",
      actorId: "actor-open",
      openedAt: "2026-03-10T10:00:00.000Z",
      idempotencyKey: "open-expired-none",
    }),
  );
  const expiredAuth = await ctx.claims.openClaim({
    id: "claim-expired-auth",
    grantId: expiredGrant.id,
    counterpartyId: "counterparty-claim",
    quantity: "1",
    description: "Tarde autorizada",
    evidence: [evidenceInput({ documentId: "doc-auth-evidence" })],
    externalAuthorization: {
      reference: "host-auth-1",
      reason: "Excepcion autorizada",
      evidenceDocumentId: "doc-auth-evidence",
    },
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    idempotencyKey: "open-expired-auth",
  });

  const history = await ctx.claimQueries.getClaimHistory(opened.id);
  const historySnapshot = await store.claims.readHistory(ClaimId.from(opened.id));
  const readHistory =
    historySnapshot === null
      ? null
      : {
          claimId: historySnapshot.claim.id.value,
          status: historySnapshot.claim.status,
          version: historySnapshot.claim.version,
          transitions: historySnapshot.claim.history.map((transition) => ({
            previousStatus: transition.previousStatus,
            newStatus: transition.newStatus,
            at: transition.at.toISOString(),
            actorId: transition.actorId,
          })),
          activeEvidence: historySnapshot.claim.evidence.map((item) => item.documentId),
          evidenceHistory: historySnapshot.evidenceHistory.map((entry) => ({
            documentId: entry.evidence.documentId,
            addedAt: entry.evidence.addedAt.toISOString(),
            actorId: entry.evidence.actorId,
            removedAt: entry.removedAt?.toISOString() ?? null,
            removedActorId: entry.removedActorId ?? null,
            removalReason: entry.removalReason ?? null,
          })),
        };
  return {
    opened,
    openReplay,
    openConflict,
    openExcess,
    review,
    reviewReplay,
    reviewConflict,
    mainResolution,
    approved,
    withEvidence,
    duplicateEvidence,
    removedEvidence,
    staleCancel,
    cancelled,
    terminalReview,
    reclaimStaleKey,
    second,
    rejected,
    related,
    expiredNoAuth,
    expiredAuth,
    fetched: await ctx.claimQueries.getClaim(opened.id),
    missing: await ctx.claimQueries.getClaim("missing"),
    history,
    missingHistory: await ctx.claimQueries.getClaimHistory("missing"),
    readHistory,
    missingReadHistory: await store.claims.readHistory(ClaimId.from("missing")),
    listAll: await ctx.claimQueries.listClaims(),
    listGrant: await ctx.claimQueries.listClaims({ grantId: grant.id }),
    listStatus: await ctx.claimQueries.listClaims({ status: "rejected" }),
    listCounterparty: await ctx.claimQueries.listClaims({
      counterpartyId: "counterparty-other",
    }),
    listWindow: await ctx.claimQueries.listClaims({
      openedAtFrom: "2026-03-10T12:00:00.000Z",
      openedAtTo: "2026-03-10T14:00:00.000Z",
    }),
    listRelated: await ctx.claimQueries.listClaims({ relatedClaimId: second.id }),
    listPaged: await ctx.claimQueries.listClaims({ limit: 2, offset: 1 }),
  };
}

test("claims repository: Postgres matches memory for lifecycle, evidence, history and queries", async () => {
  const memoryScope = new CompanyScope("company-a", "actor-1");
  const memory = await parityScenario(new InMemoryWarrantyPolicyStore(memoryScope));

  await withDatabase(async (_admin, app) => {
    const postgresScope = new CompanyScope("company-a", "actor-1");
    const postgres = await parityScenario(new PostgresWarrantyPolicyStore(app, postgresScope));
    assert.deepEqual(postgres, memory);
    assert.equal(postgres.openConflict.name, "IdempotencyKeyConflictError");
    assert.equal(postgres.openConflict.code, "IDEMPOTENCY_KEY_CONFLICT");
    assert.equal(postgres.openExcess.name, "ClaimInsufficientCoverageError");
    assert.equal(postgres.reviewConflict.code, "IDEMPOTENCY_KEY_CONFLICT");
    assert.equal(postgres.duplicateEvidence.name, "DuplicateClaimEvidenceError");
    assert.equal(postgres.staleCancel.name, "ClaimVersionConflictError");
    assert.equal(postgres.terminalReview.name, "ClaimTerminalStateError");
    assert.equal(postgres.reclaimStaleKey.name, "ClaimTerminalStateError");
    assert.equal(postgres.expiredNoAuth.name, "ClaimExternalAuthorizationRequiredError");
    assert.equal(postgres.expiredAuth.externalAuthorization.reference, "host-auth-1");
    assert.equal(postgres.expiredAuth.openedAt, "2026-03-10T10:00:00.000Z");
    assert.equal(postgres.missingHistory, null);
    assert.equal(postgres.missingReadHistory, null);
    assert.deepEqual(postgres.readHistory.activeEvidence, ["doc-claim-2"]);
    assert.deepEqual(
      postgres.readHistory.evidenceHistory.map((entry) => entry.documentId),
      ["doc-claim-1", "doc-claim-2"],
    );
    assert.equal(postgres.readHistory.evidenceHistory[0].removedAt, "2026-03-14T10:00:00.000Z");
    assert.deepEqual(
      postgres.history.entries.map((entry) => entry.kind),
      [
        "evidence-added",
        "transition",
        "transition",
        "evidence-added",
        "evidence-removed",
        "transition",
      ],
    );
    assert.deepEqual(
      postgres.listPaged.map((claim) => claim.id),
      memory.listPaged.map((claim) => claim.id),
    );

    const outbox = await _admin.query(
      `select distinct topic from warranty.outbox_message
        where company_id = 'company-a'
          and (topic like 'warranty.claim%' or topic like 'warranty.resolution%')
        order by topic`,
    );
    assert.deepEqual(
      outbox.rows.map((row) => row.topic),
      [
        "warranty.claim-approved",
        "warranty.claim-cancelled",
        "warranty.claim-opened",
        "warranty.claim-rejected",
        "warranty.resolution-revised",
      ],
    );
  });
});

test("claims repository: concurrent transitions with the same version let one win", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx);
    const claim = await ctx.claims.openClaim({
      id: "claim-race",
      grantId: grant.id,
      counterpartyId: "counterparty-claim",
      quantity: "1",
      description: "Carrera",
      actorId: "actor-open",
      openedAt: "2026-03-10T10:00:00.000Z",
      idempotencyKey: "open-race",
    });

    const results = await Promise.allSettled([
      ctx.claims.startClaimReview({
        claimId: claim.id,
        expectedVersion: 1,
        actorId: "actor-a",
        idempotencyKey: "race-a",
      }),
      ctx.claims.startClaimReview({
        claimId: claim.id,
        expectedVersion: 1,
        actorId: "actor-b",
        idempotencyKey: "race-b",
      }),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason instanceof ClaimApplicationError, true);
    assert.equal(rejected[0].reason.name, "ClaimVersionConflictError");

    const stored = await ctx.claimQueries.getClaim(claim.id);
    assert.equal(stored.version, 2);
    assert.equal(stored.status, "inReview");
    assert.equal(stored.history.length, 1);
    assert.equal(stored.history[0].actorId, fulfilled[0].value.history[0].actorId);
    assert.deepEqual(fulfilled[0].value, stored);
  });
});

test("claims repository: rejected unit of work rolls back claims, evidence and idempotency keys", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx);

    let failedId;
    await assert.rejects(
      store.run(scope, async () => {
        const claim = await ctx.claims.openClaim({
          id: "claim-rolled-back",
          grantId: grant.id,
          counterpartyId: "counterparty-claim",
          quantity: "1",
          description: "Rollback",
          evidence: [evidenceInput({ documentId: "doc-rollback" })],
          actorId: "actor-open",
          openedAt: "2026-03-10T10:00:00.000Z",
          idempotencyKey: "rollback-open",
        });
        failedId = claim.id;
        await ctx.claims.startClaimReview({
          claimId: claim.id,
          expectedVersion: 1,
          actorId: "actor-review",
          idempotencyKey: "rollback-review",
        });
        throw new Error("force claim rollback");
      }),
      /force claim rollback/,
    );
    assert.equal(await ctx.claimQueries.getClaim(failedId), null);
    assert.equal(
      (
        await _admin.query(
          "select count(*)::int as count from warranty.claim_evidence where claim_id = $1",
          [failedId],
        )
      ).rows[0].count,
      0,
    );
    const retried = await ctx.claims.openClaim({
      id: "claim-rolled-back",
      grantId: grant.id,
      counterpartyId: "counterparty-claim",
      quantity: "1",
      description: "Rollback",
      evidence: [evidenceInput({ documentId: "doc-rollback" })],
      actorId: "actor-open",
      openedAt: "2026-03-10T10:00:00.000Z",
      idempotencyKey: "rollback-open",
    });
    assert.equal(retried.id, "claim-rolled-back");
    assert.equal(retried.version, 1);
  });
});

test("claims RLS: isolates companies on a reused pool connection across reads and writes", async () => {
  await withDatabase(
    async (admin, app) => {
      const scopeA = new CompanyScope("company-a", "actor-1");
      const scopeB = new CompanyScope("company-b", "actor-1");
      const storeA = new PostgresWarrantyPolicyStore(app, scopeA);
      const storeB = new PostgresWarrantyPolicyStore(app, scopeB);
      const ctxA = commandsFor(storeA);
      const ctxB = commandsFor(storeB);
      const grantA = await seedGrant(ctxA, { policyId: "policy-a", grantId: "grant-a" });
      const grantB = await seedGrant(ctxB, { policyId: "policy-b", grantId: "grant-b" });

      const claimA = await ctxA.claims.openClaim({
        id: "claim-a",
        grantId: grantA.id,
        counterpartyId: "counterparty-claim",
        quantity: "1",
        description: "Empresa A",
        actorId: "actor-a",
        openedAt: "2026-03-10T10:00:00.000Z",
        idempotencyKey: "open-a",
      });
      const claimB = await ctxB.claims.openClaim({
        id: "claim-b",
        grantId: grantB.id,
        counterpartyId: "counterparty-claim",
        quantity: "1",
        description: "Empresa B",
        actorId: "actor-b",
        openedAt: "2026-03-10T10:00:00.000Z",
        idempotencyKey: "open-b",
      });

      assert.deepEqual(
        (await ctxA.claimQueries.listClaims()).map((claim) => claim.id),
        ["claim-a"],
      );
      assert.deepEqual(
        (await ctxB.claimQueries.listClaims()).map((claim) => claim.id),
        ["claim-b"],
      );
      assert.deepEqual(
        (await ctxA.claimQueries.listClaims()).map((claim) => claim.id),
        ["claim-a"],
      );
      assert.equal(await ctxA.claimQueries.getClaim(claimB.id), null);
      assert.equal(await ctxB.claimQueries.getClaim(claimA.id), null);
      assert.equal(await ctxA.claimQueries.getClaimHistory(claimB.id), null);
      await assert.rejects(
        () =>
          ctxA.claims.startClaimReview({
            claimId: claimB.id,
            expectedVersion: 1,
            actorId: "actor-a",
            idempotencyKey: "cross-company-review",
          }),
        (error) => error instanceof ClaimApplicationError && error.name === "ClaimNotFoundError",
      );
      assert.equal((await ctxB.claimQueries.getClaim(claimB.id)).version, 1);

      // Cross-company FK: un reclamo de A no puede referenciar el grant de B.
      await assert.rejects(
        () =>
          ctxA.claims.openClaim({
            id: "claim-cross-grant",
            grantId: grantB.id,
            counterpartyId: "counterparty-claim",
            quantity: "1",
            description: "Cruzado",
            actorId: "actor-a",
            openedAt: "2026-03-10T10:00:00.000Z",
            idempotencyKey: "open-cross-grant",
          }),
        (error) =>
          error instanceof ClaimApplicationError && error.name === "ClaimGrantNotFoundError",
      );

      // Sin contexto no hay lecturas ni escrituras.
      const probe = await app.connect();
      try {
        for (const table of ["claims", "claim_transitions", "claim_evidence"]) {
          const counted = await probe.query(`select count(*)::int as count from warranty.${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            `insert into warranty.claims
               (company_id, id, grant_id, counterparty_id, quantity, description, status,
                actor_id, opened_at, version)
             values ('company-a', 'x', $1, 'counterparty-1', '1', 'X', 'open', 'actor', now(), 1)`,
            [grantA.id],
          ),
          (error) => {
            assert.equal(error.code, "42501");
            return true;
          },
        );
      } finally {
        probe.release();
      }

      // Contexto de A no permite insertar filas de B por WITH CHECK.
      const cross = await app.connect();
      try {
        await cross.query("begin");
        await cross.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        await cross.query("savepoint expected_error");
        await assert.rejects(
          cross.query(
            `insert into warranty.claims
               (company_id, id, grant_id, counterparty_id, quantity, description, status,
                actor_id, opened_at, version)
             values ('company-b', 'x', $1, 'counterparty-1', '1', 'X', 'open', 'actor', now(), 1)`,
            [grantA.id],
          ),
          (error) => {
            assert.equal(error.code, "42501");
            return true;
          },
        );
        await cross.query("rollback to savepoint expected_error");
        await cross.query("rollback");
      } finally {
        cross.release();
      }

      // Alternancia tras rollback en la misma conexión del pool.
      const rollback = await app.connect();
      try {
        await rollback.query("begin");
        await rollback.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        const seen = await rollback.query("select count(*)::int as count from warranty.claims");
        assert.equal(seen.rows[0].count, 1);
        await rollback.query("rollback");
      } finally {
        rollback.release();
      }
      assert.deepEqual(
        (await ctxB.claimQueries.listClaims()).map((claim) => claim.id),
        ["claim-b"],
      );
      assert.deepEqual(
        (await ctxA.claimQueries.listClaims()).map((claim) => claim.id),
        ["claim-a"],
      );

      const role = await admin.query(
        "select rolbypassrls, rolsuper from pg_roles where rolname = $1",
        [appRole],
      );
      assert.equal(role.rows[0].rolbypassrls, false);
      assert.equal(role.rows[0].rolsuper, false);
      for (const table of ["claims", "claim_transitions", "claim_evidence"]) {
        const owner = await admin.query(
          "select tableowner from pg_tables where schemaname = 'warranty' and tablename = $1",
          [table],
        );
        assert.notEqual(owner.rows[0].tableowner, appRole);
      }
    },
    { max: 1 },
  );
});

test("claims constraints: triggers guard immutability, versions, evidence history and cross-company FK", async () => {
  await withDatabase(async (_admin, app) => {
    const scopeA = new CompanyScope("company-a", "actor-1");
    const scopeB = new CompanyScope("company-b", "actor-1");
    const storeA = new PostgresWarrantyPolicyStore(app, scopeA);
    const storeB = new PostgresWarrantyPolicyStore(app, scopeB);
    const ctxA = commandsFor(storeA);
    const ctxB = commandsFor(storeB);
    const grantA = await seedGrant(ctxA, { policyId: "policy-ca", grantId: "grant-ca" });
    const grantB = await seedGrant(ctxB, { policyId: "policy-cb", grantId: "grant-cb" });

    const claim = await ctxA.claims.openClaim({
      id: "claim-c",
      grantId: grantA.id,
      counterpartyId: "counterparty-claim",
      quantity: "1",
      description: "Constraint",
      evidence: [evidenceInput()],
      actorId: "actor-open",
      openedAt: "2026-03-10T10:00:00.000Z",
      idempotencyKey: "open-c",
    });
    await ctxA.claims.startClaimReview({
      claimId: claim.id,
      expectedVersion: 1,
      actorId: "actor-review",
      idempotencyKey: "review-c",
    });

    const client = await app.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      const expectSqlError = async (sql, values, predicate) => {
        await client.query("savepoint expected_error");
        try {
          await assert.rejects(client.query(sql, values), predicate);
        } finally {
          await client.query("rollback to savepoint expected_error");
        }
      };

      await expectSqlError(
        `update warranty.claims set grant_id = $2 where company_id = 'company-a' and id = $1`,
        ["claim-c", grantB.id],
        (error) => {
          assert.equal(error.code, "55000");
          return true;
        },
      );
      await expectSqlError(
        `update warranty.claims set version = 2 where company_id = 'company-a' and id = $1`,
        ["claim-c"],
        (error) => {
          assert.equal(error.code, "23514");
          return true;
        },
      );
      await expectSqlError(
        `update warranty.claims set status = 'open', version = 3 where company_id = 'company-a' and id = $1`,
        ["claim-c"],
        (error) => {
          assert.equal(error.code, "23514");
          assert.match(error.message, /transition/);
          return true;
        },
      );
      await expectSqlError(
        `delete from warranty.claims where company_id = 'company-a' and id = $1`,
        ["claim-c"],
        (error) => {
          assert.equal(error.code, "55000");
          return true;
        },
      );
      await client.query(
        `insert into warranty.claims
           (company_id, id, grant_id, counterparty_id, quantity, description, status,
            actor_id, opened_at, closed_at, version)
         values ('company-a', 'claim-terminal-sql', $1, 'c', '1', 'terminal', 'resolved',
                 'a', now(), now(), 1)`,
        [grantA.id],
      );
      await expectSqlError(
        `update warranty.claims set status = 'open', closed_at = null, version = 2
          where company_id = 'company-a' and id = 'claim-terminal-sql'`,
        [],
        (error) => {
          assert.equal(error.code, "55000");
          assert.match(error.message, /terminal/);
          return true;
        },
      );
      await expectSqlError(
        `insert into warranty.claims
           (company_id, id, grant_id, counterparty_id, quantity, description, status,
            actor_id, opened_at, closed_at, version)
         values ('company-a', 'bad-status', $1, 'c', '1', 'x', 'open', 'a', now(), now(), 1)`,
        [grantA.id],
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "claims_closed_at_check");
          return true;
        },
      );
      await expectSqlError(
        `insert into warranty.claims
           (company_id, id, grant_id, counterparty_id, quantity, description, status,
            actor_id, opened_at, version)
         values ('company-a', 'bad-quantity', $1, 'c', '1.000.0', 'x', 'open', 'a', now(), 1)`,
        [grantA.id],
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "claims_quantity_check");
          return true;
        },
      );
      await expectSqlError(
        `insert into warranty.claims
           (company_id, id, grant_id, counterparty_id, quantity, description, status,
            actor_id, opened_at, version, authorization_reference)
         values ('company-a', 'bad-auth', $1, 'c', '1', 'x', 'open', 'a', now(), 1, 'auth')`,
        [grantA.id],
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "claims_authorization_check");
          return true;
        },
      );
      await expectSqlError(
        `insert into warranty.claims
           (company_id, id, grant_id, counterparty_id, quantity, description, status,
            actor_id, opened_at, version)
         values ('company-a', 'cross-fk', $1, 'c', '1', 'x', 'open', 'a', now(), 1)`,
        [grantB.id],
        (error) => {
          assert.equal(error.code, "23503");
          assert.equal(error.constraint, "claims_grant_fk");
          return true;
        },
      );
      await expectSqlError(
        `update warranty.claim_transitions set reason = 'changed'
          where company_id = 'company-a' and claim_id = $1 and version = 2`,
        ["claim-c"],
        (error) => {
          assert.equal(error.code, "55000");
          return true;
        },
      );
      await expectSqlError(
        `delete from warranty.claim_transitions
          where company_id = 'company-a' and claim_id = $1 and version = 2`,
        ["claim-c"],
        (error) => {
          assert.equal(error.code, "55000");
          return true;
        },
      );
      await expectSqlError(
        `update warranty.claim_evidence set kind = 'video'
          where company_id = 'company-a' and claim_id = $1 and document_id = 'doc-claim-1'`,
        ["claim-c"],
        (error) => {
          assert.equal(error.code, "55000");
          return true;
        },
      );
      await client.query("rollback");
    } finally {
      client.release();
    }
  });
});
