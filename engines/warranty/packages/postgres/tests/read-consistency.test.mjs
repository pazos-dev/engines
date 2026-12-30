import test from "node:test";
import assert from "node:assert/strict";
import { CompanyScope, createWarrantyEngine } from "@pazos-dev/warranty-core";
import { PolicyQueries } from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore, WarrantyPostgresError } from "../dist/index.js";
import { PgSession } from "../dist/pg-session.js";
import { appUrl, poolFor, withDatabase } from "./support/database.mjs";

const READ_SNAPSHOT_BEGIN = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;";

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

function setupEngine(store, prefix = "pg") {
  return createWarrantyEngine({
    store,
    clock: fixedClock(),
    idGenerator: createIds(prefix),
  });
}

function policyInput(overrides = {}) {
  return {
    name: "Standard 1 month",
    description: "Cobertura base",
    direction: "issued",
    startsOn: "manual",
    term: { length: 12, unit: "month" },
    coverage: {
      description: "Falla mecanica cubierta",
      inclusions: ["Repuesto"],
      exclusions: ["Golpe"],
    },
    replacementPolicy: "remaining",
    ...overrides,
  };
}

function snapshotRef(policyId, tracking = "quantity", policyVersion = 1) {
  return { source: "policy", policyId, policyVersion, tracking };
}

function quantitySubject(quantity = "5") {
  return { kind: "quantity", sellableId: "sellable-1", quantity, physicalReferences: [] };
}

function line(lineId, kind, quantity, overrides = {}) {
  return { lineId, kind, quantity, ...overrides };
}

function isPostgresError(name) {
  return (error) => error instanceof WarrantyPostgresError && error.name === name;
}

function countingPool(pool, statements) {
  const wrapped = new WeakSet();
  return {
    async connect() {
      const client = await pool.connect();
      if (!wrapped.has(client)) {
        wrapped.add(client);
        const originalQuery = client.query.bind(client);
        client.query = (...args) => {
          const sql = typeof args[0] === "string" ? args[0] : args[0]?.text;
          if (typeof sql === "string") statements.push(sql);
          return originalQuery(...args);
        };
      }
      return client;
    },
  };
}

function withTimeout(promise, milliseconds, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), milliseconds);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function seedPolicy(engine, policyId) {
  await engine.policies.createPolicy(policyInput({ id: policyId }));
  await engine.policies.createPolicySnapshot({ policyId, tracking: "quantity" });
}

async function registerGrant(engine, { id, policyId, quantity = "5", recordedAt }) {
  return engine.grants.registerManualGrant({
    id,
    direction: "issued",
    subject: quantitySubject(quantity),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef(policyId),
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: `manual-${id}`,
    recordedAt: recordedAt ?? "2026-01-20T00:00:00.000Z",
    startsAt: "2026-02-01T00:00:00.000Z",
  });
}

async function approveRepairClaim(engine, { id, grantId, quantity }) {
  await engine.claims.openClaim({
    id,
    grantId,
    counterpartyId: "counterparty-1",
    quantity,
    description: "Falla de motor",
    actorId: "actor-open",
    openedAt: "2026-03-02T10:00:00.000Z",
    idempotencyKey: `open-${id}`,
  });
  await engine.claims.startClaimReview({
    claimId: id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: "2026-03-03T09:00:00.000Z",
    idempotencyKey: `review-${id}`,
  });
  await engine.claims.reviseResolution({
    claimId: id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Reparacion aprobada",
    lines: [line("1", "repair", quantity)],
    recordedAt: "2026-03-04T10:00:00.000Z",
    idempotencyKey: `resolution-${id}`,
  });
  return engine.claims.approveClaim({
    claimId: id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-05T11:00:00.000Z",
    idempotencyKey: `approve-${id}`,
  });
}

test("read consistency: readSnapshot uses repeatable read read-only and write UoW keeps default isolation", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-isolation", "actor-1");
    const statements = [];
    const counted = countingPool(app, statements);
    const session = new PgSession(counted, scope);
    const store = new PostgresWarrantyPolicyStore(counted, scope);

    statements.length = 0;
    const readInfo = await session.readSnapshot(() =>
      session.withCompany(async (client) => {
        const isolation = await client.query("show transaction_isolation");
        const readOnly = await client.query("show transaction_read_only");
        return {
          isolation: isolation.rows[0].transaction_isolation,
          readOnly: readOnly.rows[0].transaction_read_only,
        };
      }),
    );
    assert.deepEqual(readInfo, { isolation: "repeatable read", readOnly: "on" });
    assert.ok(statements.includes(READ_SNAPSHOT_BEGIN));
    assert.ok(statements.some((sql) => sql.includes("set_config('app.company_id'")));
    assert.ok(statements.includes("commit"));

    statements.length = 0;
    assert.equal(await store.withReadSnapshot(async () => "ok"), "ok");
    assert.equal(
      statements.filter((sql) => sql === READ_SNAPSHOT_BEGIN).length,
      1,
      "public store must use the exact read snapshot BEGIN",
    );
    assert.ok(statements.includes("commit"));

    statements.length = 0;
    const writeInfo = await session.transaction(scope, () =>
      session.withCompany(async (client) => {
        const isolation = await client.query("show transaction_isolation");
        const readOnly = await client.query("show transaction_read_only");
        return {
          isolation: isolation.rows[0].transaction_isolation,
          readOnly: readOnly.rows[0].transaction_read_only,
        };
      }),
    );
    assert.deepEqual(writeInfo, { isolation: "read committed", readOnly: "off" });
    assert.ok(statements.includes("begin"));
    assert.equal(
      statements.some((sql) => sql.toLowerCase().includes("repeatable read")),
      false,
    );
    assert.ok(statements.includes("commit"));
  });
});

test("read consistency: snapshot reads stay stable across committed writes and nested reads join", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-snapshot-stable", "actor-1");
    const statements = [];
    const readPool = countingPool(app, statements);
    const writePool = poolFor(appUrl());
    try {
      const writeStore = new PostgresWarrantyPolicyStore(writePool, scope);
      const writer = setupEngine(writeStore, "write");
      await seedPolicy(writer, "policy-stable");
      await registerGrant(writer, { id: "grant-stable", policyId: "policy-stable" });
      await registerGrant(writer, { id: "grant-correctable", policyId: "policy-stable" });
      await approveRepairClaim(writer, {
        id: "claim-stable",
        grantId: "grant-stable",
        quantity: "2",
      });

      const readStore = new PostgresWarrantyPolicyStore(readPool, scope);
      const reader = setupEngine(readStore, "read");
      const at = "2026-03-10T10:00:00.000Z";

      statements.length = 0;
      const snapshot = await readStore.withReadSnapshot(async () => {
        const readDatasets = async () => ({
          grants: await reader.grants.listGrants({ page: { limit: 10, total: true } }),
          coverage: await reader.grants.listCoverage({ at, page: { limit: 10, total: true } }),
          grantCoverage: await reader.grants.getCoverage({ grantId: "grant-stable", at }),
          claims: await reader.claims.listClaims({ page: { limit: 10, total: true } }),
          claim: await reader.claims.getClaim("claim-stable"),
          history: await reader.claims.getClaimHistory("claim-stable"),
          executions: await reader.claims.getClaimExecutions("claim-stable"),
        });
        const before = await readDatasets();

        await withTimeout(
          (async () => {
            await registerGrant(writer, { id: "grant-after-snapshot", policyId: "policy-stable" });
            await writer.grants.correctGrantDates({
              grantId: "grant-correctable",
              startsAt: "2026-03-15T00:00:00.000Z",
              recordedAt: "2026-03-09T00:00:00.000Z",
              actorId: "actor-correction",
              reason: "Correccion concurrente",
              idempotencyKey: "correction-concurrent",
            });
            await writer.claims.confirmExecution({
              claimId: "claim-stable",
              expectedVersion: 4,
              lineId: "1",
              quantity: "1",
              occurredAt: "2026-03-09T10:00:00.000Z",
              recordedAt: "2026-03-09T10:05:00.000Z",
              reference: {
                source: "workorder",
                resourceType: "work-order",
                resourceId: "wo-snapshot-1",
              },
              actorId: "actor-exec",
              executionId: "exec-snapshot-1",
              idempotencyKey: "exec-snapshot-1",
            });
            await writer.claims.openClaim({
              id: "claim-after-snapshot",
              grantId: "grant-stable",
              counterpartyId: "counterparty-1",
              quantity: "1",
              description: "Claim concurrente",
              actorId: "actor-open",
              openedAt: "2026-03-08T10:00:00.000Z",
              idempotencyKey: "open-after-snapshot",
            });
          })(),
          15000,
          "writer blocked while read snapshot is open",
        );

        const after = await readDatasets();
        const readModelGrants = await readStore.readModels.listGrants({
          page: { limit: 10, total: true },
        });
        const readModelCoverage = await readStore.readModels.listCoverage({
          at,
          page: { limit: 10, total: true },
        });
        return { before, after, readModelGrants, readModelCoverage };
      });

      assert.deepEqual(snapshot.after.grants, snapshot.before.grants);
      assert.deepEqual(snapshot.after.coverage, snapshot.before.coverage);
      assert.deepEqual(snapshot.after.grantCoverage, snapshot.before.grantCoverage);
      assert.deepEqual(snapshot.after.claims, snapshot.before.claims);
      assert.deepEqual(snapshot.after.claim, snapshot.before.claim);
      assert.deepEqual(snapshot.after.history, snapshot.before.history);
      assert.deepEqual(snapshot.after.executions, snapshot.before.executions);
      assert.deepEqual(snapshot.readModelGrants, snapshot.before.grants);
      assert.deepEqual(snapshot.readModelCoverage, snapshot.before.coverage);
      assert.equal(
        statements.filter((sql) => sql === READ_SNAPSHOT_BEGIN).length,
        1,
        "nested facade and read model reads must join the outer snapshot",
      );

      const freshGrants = await reader.grants.listGrants({ page: { limit: 10, total: true } });
      assert.equal(
        freshGrants.items.some((grant) => grant.id === "grant-after-snapshot"),
        true,
      );
      const freshClaims = await reader.claims.listClaims({ page: { limit: 10, total: true } });
      assert.equal(
        freshClaims.items.some((claim) => claim.id === "claim-after-snapshot"),
        true,
      );
      assert.equal((await reader.claims.getClaimExecutions("claim-stable")).length, 1);
      const freshClaim = await reader.claims.getClaim("claim-stable");
      assert.ok(freshClaim.version > snapshot.before.claim.version);
      const freshHistory = await reader.claims.getClaimHistory("claim-stable");
      assert.ok(freshHistory.entries.length > snapshot.before.history.entries.length);
      const freshCoverage = await reader.grants.getCoverage({ grantId: "grant-stable", at });
      assert.notDeepEqual(freshCoverage.balance, snapshot.before.grantCoverage.balance);
      const correctedCoverage = await reader.grants.getCoverage({
        grantId: "grant-correctable",
        at,
      });
      assert.equal(correctedCoverage.status, "pending");
    } finally {
      await writePool.end();
    }
  });
});

test("read consistency: nested snapshots join, write/read conflicts are typed, pool reuse and RLS stay safe", async () => {
  await withDatabase(
    async (_admin, app) => {
      const scopeA = new CompanyScope("company-consistent-a", "actor-1");
      const scopeB = new CompanyScope("company-consistent-b", "actor-2");
      const storeA = new PostgresWarrantyPolicyStore(app, scopeA);
      const engineA = setupEngine(storeA, "readA");
      const storeB = new PostgresWarrantyPolicyStore(app, scopeB);
      const engineB = setupEngine(storeB, "readB");
      await seedPolicy(engineA, "policy-a");
      await registerGrant(engineA, { id: "grant-a", policyId: "policy-a" });
      await seedPolicy(engineB, "policy-b");
      await registerGrant(engineB, { id: "grant-b", policyId: "policy-b" });

      const statements = [];
      const countedPool = countingPool(app, statements);
      const countedStore = new PostgresWarrantyPolicyStore(countedPool, scopeA);
      statements.length = 0;
      const nestedIds = await countedStore.withReadSnapshot(async () => {
        const outer = await countedStore.readModels.listGrants({ page: { limit: 10 } });
        const inner = await countedStore.withReadSnapshot(() =>
          countedStore.readModels.listGrants({ page: { limit: 10 } }),
        );
        assert.deepEqual(inner, outer);
        return outer.items.map((grant) => grant.id);
      });
      assert.deepEqual(nestedIds, ["grant-a"]);
      assert.equal(
        statements.filter((sql) => sql === READ_SNAPSHOT_BEGIN).length,
        1,
        "nested read snapshot must join the outer one",
      );

      const idsA = await storeA.withReadSnapshot(async () =>
        (await engineA.grants.listGrants({ page: { limit: 10 } })).items.map((grant) => grant.id),
      );
      assert.deepEqual(idsA, ["grant-a"]);
      const idsB = await storeB.withReadSnapshot(async () =>
        (await engineB.grants.listGrants({ page: { limit: 10 } })).items.map((grant) => grant.id),
      );
      assert.deepEqual(idsB, ["grant-b"]);

      for (const attempt of [
        () => storeA.run(scopeA, () => storeA.withReadSnapshot(async () => "never")),
        () => storeA.run(scopeA, () => engineA.grants.listGrants()),
        () => storeA.run(scopeA, () => new PolicyQueries(storeA).listPolicies()),
      ]) {
        await assert.rejects(attempt, isPostgresError("ReadSnapshotConflictError"));
      }

      await assert.rejects(
        () => storeA.withReadSnapshot(() => storeA.run(scopeA, async () => "never")),
        isPostgresError("WriteInReadSnapshotError"),
      );
      await assert.rejects(
        () =>
          storeA.withReadSnapshot(() =>
            engineA.policies.createPolicy(policyInput({ id: "policy-blocked" })),
          ),
        isPostgresError("WriteInReadSnapshotError"),
      );
      assert.equal(
        await storeA.withReadSnapshot(() => engineA.policies.getPolicy("policy-blocked")),
        null,
      );

      await assert.rejects(
        () =>
          storeA.withReadSnapshot(async () => {
            const visible = await engineA.grants.getGrant("grant-a");
            assert.equal(visible.id, "grant-a");
            throw new Error("snapshot failure");
          }),
        /snapshot failure/,
      );

      const probe = await app.connect();
      try {
        for (const table of ["policies", "grants", "claims"]) {
          const counted = await probe.query(`select count(*)::int as count from warranty.${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context after snapshot error`);
        }
      } finally {
        probe.release();
      }

      const created = await engineA.policies.createPolicy(
        policyInput({ id: "policy-after-error" }),
      );
      assert.equal(created.id, "policy-after-error");
      const after = await storeA.withReadSnapshot(() =>
        engineA.policies.listPolicies({ page: { limit: 10 } }),
      );
      assert.deepEqual(after.items.map((policy) => policy.id).toSorted(), [
        "policy-a",
        "policy-after-error",
      ]);
    },
    { max: 1 },
  );
});

test("read consistency: concurrent facade reads and writes keep cursor pages and derived data stable without blocking writers", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-concurrent-read", "actor-1");
    const statements = [];
    const readPool = countingPool(app, statements);
    const writePool = poolFor(appUrl());
    try {
      const writeStore = new PostgresWarrantyPolicyStore(writePool, scope);
      const writer = setupEngine(writeStore, "write");
      await seedPolicy(writer, "policy-concurrent");
      for (const [id, recordedAt] of [
        ["grant-1", "2026-01-01T00:00:00.000Z"],
        ["grant-2", "2026-01-02T00:00:00.000Z"],
        ["grant-3", "2026-01-03T00:00:00.000Z"],
      ]) {
        await registerGrant(writer, { id, policyId: "policy-concurrent", recordedAt });
      }
      const approved = await approveRepairClaim(writer, {
        id: "claim-1",
        grantId: "grant-1",
        quantity: "3",
      });
      assert.equal(approved.status, "approved");

      const readStore = new PostgresWarrantyPolicyStore(readPool, scope);
      const reader = setupEngine(readStore, "read");
      const at = "2026-03-10T10:00:00.000Z";

      statements.length = 0;
      const result = await readStore.withReadSnapshot(async () => {
        const firstPage = await reader.grants.listGrants({ page: { limit: 2, total: true } });
        assert.equal(firstPage.total, 3);
        assert.equal(firstPage.items.length, 2);
        assert.equal(typeof firstPage.nextCursor, "string");

        const initial = {
          grants: await reader.grants.listGrants({ page: { limit: 10, total: true } }),
          coverage: await reader.grants.listCoverage({ at, page: { limit: 10, total: true } }),
          grantCoverage: await reader.grants.getCoverage({ grantId: "grant-1", at }),
          claims: await reader.claims.listClaims({ page: { limit: 10, total: true } }),
          claim: await reader.claims.getClaim("claim-1"),
          history: await reader.claims.getClaimHistory("claim-1"),
          executions: await reader.claims.getClaimExecutions("claim-1"),
        };

        await withTimeout(
          (async () => {
            await writer.claims.confirmExecution({
              claimId: "claim-1",
              expectedVersion: 4,
              lineId: "1",
              quantity: "1",
              occurredAt: "2026-03-09T10:00:00.000Z",
              recordedAt: "2026-03-09T10:05:00.000Z",
              reference: {
                source: "workorder",
                resourceType: "work-order",
                resourceId: "wo-concurrent-1",
              },
              actorId: "actor-exec",
              executionId: "exec-concurrent-1",
              idempotencyKey: "exec-concurrent-1",
            });
            await writer.grants.correctGrantDates({
              grantId: "grant-2",
              startsAt: "2026-03-15T00:00:00.000Z",
              recordedAt: "2026-03-09T00:00:00.000Z",
              actorId: "actor-correction",
              reason: "Correccion concurrente",
              idempotencyKey: "correct-concurrent-2",
            });
            await writer.claims.openClaim({
              id: "claim-2",
              grantId: "grant-3",
              counterpartyId: "counterparty-1",
              quantity: "1",
              description: "Claim concurrente",
              actorId: "actor-open",
              openedAt: "2026-03-08T10:00:00.000Z",
              idempotencyKey: "open-claim-2",
            });
            await registerGrant(writer, {
              id: "grant-4",
              policyId: "policy-concurrent",
              recordedAt: "2026-01-04T00:00:00.000Z",
            });
          })(),
          15000,
          "writer blocked while read snapshot is open",
        );

        const secondPage = await reader.grants.listGrants({
          page: { limit: 2, cursor: firstPage.nextCursor },
        });
        const pageIds = [...firstPage.items, ...secondPage.items].map((grant) => grant.id);
        assert.equal(secondPage.items.length, 1);
        assert.equal(secondPage.nextCursor, undefined);
        assert.equal(new Set(pageIds).size, 3);
        assert.deepEqual(
          pageIds,
          initial.grants.items.map((grant) => grant.id),
        );

        const after = {
          grants: await reader.grants.listGrants({ page: { limit: 10, total: true } }),
          coverage: await reader.grants.listCoverage({ at, page: { limit: 10, total: true } }),
          grantCoverage: await reader.grants.getCoverage({ grantId: "grant-1", at }),
          claims: await reader.claims.listClaims({ page: { limit: 10, total: true } }),
          claim: await reader.claims.getClaim("claim-1"),
          history: await reader.claims.getClaimHistory("claim-1"),
          executions: await reader.claims.getClaimExecutions("claim-1"),
          readModelGrants: await readStore.readModels.listGrants({
            page: { limit: 10, total: true },
          }),
        };
        return { firstPage, secondPage, initial, after };
      });

      assert.equal(result.firstPage.total, 3);
      assert.deepEqual(result.after.grants, result.initial.grants);
      assert.deepEqual(result.after.coverage, result.initial.coverage);
      assert.deepEqual(result.after.grantCoverage, result.initial.grantCoverage);
      assert.deepEqual(result.after.claims, result.initial.claims);
      assert.deepEqual(result.after.claim, result.initial.claim);
      assert.deepEqual(result.after.history, result.initial.history);
      assert.deepEqual(result.after.executions, result.initial.executions);
      assert.deepEqual(result.after.readModelGrants, result.initial.grants);
      assert.equal(
        statements.filter((sql) => sql === READ_SNAPSHOT_BEGIN).length,
        1,
        "the whole read snapshot must reuse one REPEATABLE READ READ ONLY transaction",
      );

      const fresh = await reader.grants.listGrants({ page: { limit: 10, total: true } });
      assert.deepEqual(
        fresh.items.map((grant) => grant.id),
        ["grant-1", "grant-2", "grant-3", "grant-4"],
      );
      const freshClaims = await reader.claims.listClaims({ page: { limit: 10, total: true } });
      assert.equal(freshClaims.items.length, 2);
      assert.equal((await reader.claims.getClaimExecutions("claim-1")).length, 1);
      const freshCoverage = await reader.grants.getCoverage({ grantId: "grant-1", at });
      assert.notDeepEqual(freshCoverage.balance, result.initial.grantCoverage.balance);
      const correctedCoverage = await reader.grants.getCoverage({ grantId: "grant-2", at });
      assert.equal(correctedCoverage.status, "pending");
      const freshHistory = await reader.claims.getClaimHistory("claim-1");
      assert.ok(freshHistory.entries.length > result.initial.history.entries.length);
    } finally {
      await writePool.end();
    }
  });
});
