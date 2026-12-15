import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  AcceptInvitation,
  CreateCompany,
  Email,
  Invitation,
  InvitationId,
  InviteMember,
  RevokeSession,
} from "@pazos-dev/identity-core";

import { PgDatabase, PgIdempotencyStore } from "../dist/index.js";
import { adapterOf, seatLimitReader } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  at,
  companyIdOf,
  countRows,
  countWhere,
  deferred,
  fixedClock,
  membershipOf,
  roleIdOf,
  seedCompany,
  seedRole,
  seedUser,
  sessionOf,
  settlesWithin,
  uuid,
} from "./helpers/identity.mjs";

function claiming(adapter, actor, company, ownerRole, key, email) {
  return InviteMember.execute(
    adapter.memberships,
    adapter.roles,
    adapter.seats,
    adapter.seatUsage,
    adapter.pendingInvitations,
    adapter.invitations,
    adapter.companyPermissions,
    adapter.catalog,
    adapter.companies,
    adapter.users,
    adapter.companyWork,
    adapter.tokens,
    adapter.ids,
    fixedClock(T0),
    {
      companyId: company.id,
      ownerRoleId: ownerRole.id,
      email,
      roleIds: [],
      actor: {
        companyId: company.id,
        userId: actor.id,
        membershipId: actor.membershipId,
      },
      idempotencyKey: key,
    },
    undefined,
    adapter.idempotency,
  );
}

async function seedInvitableCompany(pool, maxUsers) {
  const adapter = adapterOf(pool, { seats: seatLimitReader(maxUsers) });
  const company = await seedCompany(pool);
  const owner = await seedUser(pool, { email: "owner@example.com" });
  const ownerRole = await seedRole(pool, {
    companyId: company.id,
    name: "Owner",
    isSystem: true,
  });
  const ownerMembership = membershipOf({
    companyId: company.id,
    userId: owner.id,
    roleIds: [ownerRole.id],
  });

  await adapter.memberships.insert(ownerMembership);

  return {
    adapter,
    company,
    actor: { id: owner.id, membershipId: ownerMembership.id.value },
    ownerRole,
  };
}

integrationTest(
  "the idempotency store acquires, replays and detects a different payload in the same scope",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const store = new PgIdempotencyStore(database);
      const scope = { operation: "testOperation", actorId: "actor-1", companyId: "company-1" };
      const keyHash = "a".repeat(64);
      const requestHash = "b".repeat(64);
      const claim = { scope, keyHash, requestHash, now: T0, expiresAt: at(60_000) };

      const acquired = await database.transaction(async () => {
        const outcome = await store.claim(claim);
        await store.storeResult({ scope, keyHash, result: { reference: "ref-1" } });
        return outcome;
      });

      assert.deepEqual(acquired, { status: "acquired" });

      const replayed = await database.transaction(() => store.claim(claim));

      assert.deepEqual(replayed, { status: "replayed", result: { reference: "ref-1" } });

      const conflict = await database.transaction(() =>
        store.claim({ ...claim, requestHash: "c".repeat(64) }),
      );

      assert.deepEqual(conflict, { status: "conflict" });

      const otherActor = await database.transaction(() =>
        store.claim({ ...claim, scope: { ...scope, actorId: "actor-2" } }),
      );
      const otherCompany = await database.transaction(() =>
        store.claim({ ...claim, scope: { ...scope, companyId: "company-2" } }),
      );
      const otherOperation = await database.transaction(() =>
        store.claim({ ...claim, scope: { ...scope, operation: "anotherOperation" } }),
      );

      assert.equal(otherActor.status, "acquired", "el actor forma parte del alcance");
      assert.equal(otherCompany.status, "acquired", "la compania forma parte del alcance");
      assert.equal(otherOperation.status, "acquired", "la operacion forma parte del alcance");
    });
  },
);

integrationTest(
  "absent actor and company collide with themselves, not with present values",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const store = new PgIdempotencyStore(database);
      const scope = { operation: "globalOperation" };
      const claim = {
        scope,
        keyHash: "d".repeat(64),
        requestHash: "e".repeat(64),
        now: T0,
        expiresAt: at(60_000),
      };

      const first = await database.transaction(async () => {
        const outcome = await store.claim(claim);
        await store.storeResult({
          scope,
          keyHash: claim.keyHash,
          result: { reference: "global-1" },
        });
        return outcome;
      });

      assert.deepEqual(first, { status: "acquired" });

      const replay = await database.transaction(() => store.claim(claim));
      const withActor = await database.transaction(() =>
        store.claim({ ...claim, scope: { operation: "globalOperation", actorId: "actor-1" } }),
      );

      assert.deepEqual(replay, { status: "replayed", result: { reference: "global-1" } });
      assert.equal(withActor.status, "acquired");
    });
  },
);

integrationTest("an expired idempotency row is reclaimed by the next request", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const database = new PgDatabase(pool);
    const store = new PgIdempotencyStore(database);
    const scope = { operation: "expiringOperation", actorId: "actor-1" };
    const keyHash = "f".repeat(64);
    const base = { scope, keyHash, now: T0, expiresAt: at(1000) };

    await database.transaction(async () => {
      assert.equal(
        (await store.claim({ ...base, requestHash: "1".repeat(64) })).status,
        "acquired",
      );
      await store.storeResult({
        scope,
        keyHash,
        result: { reference: "old" },
      });
    });

    const beforeExpiry = await database.transaction(() =>
      store.claim({ ...base, requestHash: "1".repeat(64), now: at(999) }),
    );

    assert.deepEqual(beforeExpiry, { status: "replayed", result: { reference: "old" } });

    const renewed = await database.transaction(async () => {
      const outcome = await store.claim({
        ...base,
        requestHash: "2".repeat(64),
        now: at(1000),
        expiresAt: at(2000),
      });
      if (outcome.status === "acquired") {
        await store.storeResult({ scope, keyHash, result: { reference: "new" } });
      }
      return outcome;
    });

    assert.deepEqual(renewed, { status: "acquired" });
    assert.equal(await countRows(pool, "idempotency_key"), 1);

    const afterRenewal = await database.transaction(() =>
      store.claim({
        ...base,
        requestHash: "2".repeat(64),
        now: at(1001),
        expiresAt: at(2000),
      }),
    );

    assert.deepEqual(afterRenewal, { status: "replayed", result: { reference: "new" } });
  });
});

integrationTest(
  "two concurrent claims for one key wait and resolve to acquired then replayed",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const store = new PgIdempotencyStore(database);
      const scope = { operation: "concurrentOperation", actorId: "actor-1" };
      const keyHash = "9".repeat(64);
      const claim = {
        scope,
        keyHash,
        requestHash: "8".repeat(64),
        now: T0,
        expiresAt: at(60_000),
      };
      const written = deferred();
      const release = deferred();

      const first = database.transaction(async () => {
        const outcome = await store.claim(claim);
        await store.storeResult({ scope, keyHash, result: { reference: "shared" } });
        written.resolve();
        await release.promise;
        return outcome;
      });

      await written.promise;
      const second = database.transaction(() => store.claim(claim));

      assert.equal(
        await settlesWithin(second, 100),
        false,
        "el segundo insert espera a que la transaccion abierta confirme o revierta",
      );

      release.resolve();

      assert.deepEqual(await first, { status: "acquired" });
      assert.deepEqual(await second, { status: "replayed", result: { reference: "shared" } });
      assert.equal(await countRows(pool, "idempotency_key"), 1);
    });
  },
);

integrationTest(
  "two simultaneous inviteMember calls with one key invite once and both answer coherently",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const { adapter, company, actor, ownerRole } = await seedInvitableCompany(pool, 5);
      const call = () =>
        claiming(adapter, actor, company, ownerRole, "invite-concurrent", "guest@example.com");

      const results = await Promise.all([call(), call()]);
      const snapshot = results.map((result) => result.invitation.id);

      assert.equal(snapshot[0], snapshot[1], "las dos respuestas apuntan a la misma invitacion");
      assert.equal(results.filter((result) => result.replayed === true).length, 1);
      assert.equal(results.filter((result) => typeof result.token === "string").length, 1);
      assert.equal(results.filter((result) => result.token === null).length, 1);
      assert.equal(await countRows(pool, "invitation"), 1, "la invitacion se creo una sola vez");
      assert.equal(await countRows(pool, "idempotency_key"), 1);

      const { rows } = await pool.query(
        "select operation, company_id, actor_id, key_hash, result from idempotency_key",
      );
      const row = rows[0];
      const rawToken = results.find((result) => typeof result.token === "string").token;

      assert.equal(row.operation, "inviteMember");
      assert.equal(row.company_id, company.id);
      assert.equal(row.actor_id, actor.id);
      assert.equal(row.key_hash, createHash("sha256").update("invite-concurrent").digest("hex"));
      assert.deepEqual(row.result, {
        invitationId: snapshot[0],
        companyId: company.id,
      });
      assert.equal(JSON.stringify(row).includes(rawToken), false);
    });
  },
);

integrationTest(
  "a reused key with another invite payload conflicts with the named error",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const { adapter, company, actor, ownerRole } = await seedInvitableCompany(pool, 5);

      await claiming(adapter, actor, company, ownerRole, "invite-key", "first@example.com");

      await assert.rejects(
        () => claiming(adapter, actor, company, ownerRole, "invite-key", "second@example.com"),
        (error) => {
          assert.equal(error.name, "IdempotencyKeyConflictError");
          return true;
        },
      );
      assert.equal(await countRows(pool, "invitation"), 1);
      assert.equal(await countRows(pool, "idempotency_key"), 1);
    });
  },
);

integrationTest("a failed invite leaves the key retryable in a new transaction", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    let maxUsers = 1;
    const adapter = adapterOf(pool, { seats: seatLimitReader(() => maxUsers) });
    const company = await seedCompany(pool);
    const owner = await seedUser(pool, { email: "owner@example.com" });
    const ownerRole = await seedRole(pool, {
      companyId: company.id,
      name: "Owner",
      isSystem: true,
    });
    const ownerMembership = membershipOf({
      companyId: company.id,
      userId: owner.id,
      roleIds: [ownerRole.id],
    });

    await adapter.memberships.insert(ownerMembership);
    const actor = { id: owner.id, membershipId: ownerMembership.id.value };
    const call = () =>
      claiming(adapter, actor, company, ownerRole, "retryable-key", "guest@example.com");

    await assert.rejects(call(), (error) => error.name === "SeatLimitReachedError");
    assert.equal(await countRows(pool, "idempotency_key"), 0, "el rollback se lleva el reclamo");
    assert.equal(await countRows(pool, "invitation"), 0);

    maxUsers = 2;

    const retried = await call();

    assert.equal(typeof retried.token, "string");
    assert.equal(retried.replayed, undefined);
    assert.equal(await countRows(pool, "invitation"), 1);
    assert.equal(await countRows(pool, "idempotency_key"), 1);
  });
});

integrationTest(
  "acceptInvitation replays safely and never stores the raw token or secret",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const rawToken = "raw-invitation-token-secret";
      const invitation = new Invitation({
        id: new InvitationId(uuid()),
        companyId: companyIdOf(company.id),
        email: new Email("guest@example.com"),
        roleIds: [],
        expiresAt: at(24 * 60 * 60 * 1000),
        tokenHash: await adapter.tokens.hash(rawToken),
      });

      await adapter.invitations.insert(invitation);

      const call = () =>
        AcceptInvitation.execute(
          adapter.users,
          adapter.memberships,
          adapter.membershipExistence,
          adapter.roles,
          { ownerRoleId: async () => roleIdOf(uuid()) },
          adapter.companies,
          adapter.invitations,
          adapter.challenges,
          adapter.companyPermissions,
          adapter.catalog,
          adapter.companyWork,
          adapter.tokens,
          adapter.ids,
          fixedClock(T0),
          { token: rawToken, idempotencyKey: "accept-key" },
          undefined,
          adapter.idempotency,
        );

      const first = await call();
      const replay = await call();

      assert.equal(typeof first.emailVerificationToken, "string");
      assert.equal(replay.replayed, true);
      assert.equal(replay.emailVerificationToken, null);
      assert.equal(replay.membership.id.value, first.membership.id.value);
      assert.equal(replay.user.id.value, first.user.id.value);
      assert.equal(await countRows(pool, "membership"), 1);
      assert.equal(await countRows(pool, "user"), 1);

      const { rows } = await pool.query(
        "select result, request_hash, key_hash from idempotency_key",
      );
      const serialized = JSON.stringify(rows[0]);

      assert.equal(serialized.includes(rawToken), false);
      assert.equal(serialized.includes(first.emailVerificationToken), false);
      assert.equal(rows[0].request_hash.includes(rawToken), false);
    });
  },
);

integrationTest(
  "revokeSession replays its safe reference and writes the revocation once",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      const tokenHash = await adapter.tokens.hash("session-token-secret");
      const session = sessionOf({
        userId: user.id,
        companyId: company.id,
        tokenHash,
      });

      await adapter.sessions.insert(session);

      const call = () =>
        RevokeSession.execute(
          adapter.sessions,
          fixedClock(at(1000)),
          { actorUserId: user.id, sessionId: session.id.value, idempotencyKey: "revoke-key" },
          undefined,
          { store: adapter.idempotency, unitOfWork: adapter.companyWork },
          adapter.userWork,
        );

      const first = await call();
      const replay = await call();

      assert.equal(first.session.revokedAt, at(1000).toISOString());
      assert.equal(replay.replayed, true);
      assert.equal(replay.sessionId, session.id.value);
      assert.equal(replay.companyId, company.id);
      assert.equal(
        await countWhere(pool, "session", "revoked_at is not null", []),
        1,
        "la revocacion existe una sola vez",
      );

      const { rows } = await pool.query("select result from idempotency_key");

      assert.equal(JSON.stringify(rows[0].result).includes(tokenHash), false);
      assert.deepEqual(rows[0].result, {
        sessionId: session.id.value,
        userId: user.id,
        companyId: company.id,
        revokedAt: at(1000).toISOString(),
      });
    });
  },
);

integrationTest("createCompany replays its references and creates the company once", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool, { seats: seatLimitReader(5) });
    const owner = await seedUser(pool, { email: "owner@example.com" });
    const input = {
      name: "Acme",
      ownerUserId: owner.id,
      roles: [{ name: "Owner", isOwner: true }, { name: "Member" }],
      idempotencyKey: "company-key",
    };
    const call = () =>
      CreateCompany.execute(
        adapter.companies,
        adapter.memberships,
        adapter.roles,
        adapter.users,
        adapter.companyWork,
        adapter.ids,
        fixedClock(T0),
        input,
        adapter.seats,
        undefined,
        adapter.idempotency,
      );

    const first = await call();
    const replay = await call();

    assert.equal(replay.replayed, true);
    assert.equal(replay.company.id.value, first.company.id.value);
    assert.equal(replay.membership.id.value, first.membership.id.value);
    assert.equal(await countRows(pool, "company"), 1);
    assert.equal(await countRows(pool, "role"), 2);
    assert.equal(await countRows(pool, "membership"), 1);
    assert.equal(await countRows(pool, "idempotency_key"), 1);
  });
});
