import assert from "node:assert/strict";
import test from "node:test";

import { AuditEntry, Login, PermissionCatalog, RenameCompany } from "@pazos-dev/identity-core";

import { COMPANY_LOCK_SQL, PgAuditWriter, USER_LOCK_SQL } from "../dist/index.js";
import { PASSWORD, adapterOf } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  companyIdOf,
  countRows,
  countWhere,
  deferred,
  fakeHasher,
  fixedClock,
  membershipOf,
  pause,
  seedCompany,
  seedCredential,
  seedPermission,
  seedRole,
  seedUser,
  userIdOf,
  uuid,
} from "./helpers/identity.mjs";

// T22 (S11, S13, S18): el deadlock 40P01 de la carga mixta de PostgreSQL.
//
// Login toma el lock de la fila de `user` y las mutaciones de compania toman el lock de la fila de
// `company`. La auditoria aceptada corre adentro de la misma transaccion y su FK a `user` y `company`
// pide KEY SHARE sobre la fila referenciada. Con locks `FOR UPDATE` en las dos unidades de trabajo,
// la transaccion de login (user -> pide company) y la de compania (company -> pide user) forman un
// ciclo. Con `FOR NO KEY UPDATE` el KEY SHARE de la FK no conflictua y la serializacion
// escritor-escritor sigue intacta.

const SETTINGS_WRITE = "identity.company.settings.write";
const CATALOG = new PermissionCatalog([{ key: SETTINGS_WRITE, disableable: false }]);

function deadlockReason(results) {
  return results
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason?.sqlState ?? result.reason?.message ?? String(result.reason))
    .join(", ");
}

function auditedEntry(action, resourceType, user, company) {
  return AuditEntry.accepted({
    action,
    resourceType,
    resourceId: uuid(),
    occurredAt: T0.getTime(),
    actorUserId: user.id,
    companyId: company.id,
  });
}

integrationTest(
  "a user lock plus audit insert and a company lock plus audit insert do not cycle",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const writer = new PgAuditWriter(adapter.database);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      let locked = 0;
      let releaseBoth;
      const bothLocked = new Promise((resolve) => {
        releaseBoth = resolve;
      });
      const waitForBothLocks = () => {
        locked += 1;
        if (locked === 2) releaseBoth();
        return bothLocked;
      };

      const userSide = adapter.userWork.runLocked(userIdOf(user.id), async () => {
        await waitForBothLocks();
        await writer.record(auditedEntry("login.succeeded", "session", user, company));
        return "user";
      });
      const companySide = adapter.companyWork.runLocked(companyIdOf(company.id), async () => {
        await waitForBothLocks();
        await writer.record(auditedEntry("company.renamed", "company", user, company));
        return "company";
      });

      const results = await Promise.allSettled([userSide, companySide]);
      const reason = deadlockReason(results);

      assert.equal(results.filter((result) => result.status === "rejected").length, 0, reason);
      assert.deepEqual(
        results.map((result) => result.value),
        ["user", "company"],
      );
      assert.equal(await countRows(pool, "security_audit"), 2);
    });
  },
);

async function seedAuditedWorld(pool, adapter, index) {
  const company = await seedCompany(pool, {
    name: `Company ${index}`,
    slug: `company-${index}`,
  });
  const user = await seedUser(pool, { email: `user${index}@example.com` });
  const role = await seedRole(pool, {
    companyId: company.id,
    name: "Owner",
    isSystem: true,
    permissionKeys: [SETTINGS_WRITE],
  });
  const membership = membershipOf({
    companyId: company.id,
    userId: user.id,
    roleIds: [role.id],
  });

  await adapter.memberships.insert(membership);
  await seedCredential(pool, { userId: user.id });

  return {
    company,
    user,
    actor: {
      companyId: company.id,
      userId: user.id,
      membershipId: membership.id.value,
    },
  };
}

integrationTest(
  "mixed audited logins and audited company renames never deadlock across iterations and rows",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool, { catalog: CATALOG });
      const writer = new PgAuditWriter(adapter.database);
      const hasher = fakeHasher();

      await seedPermission(pool, SETTINGS_WRITE);
      const worlds = [];

      for (let index = 0; index < 3; index += 1) {
        worlds.push(await seedAuditedWorld(pool, adapter, index));
      }

      const rounds = 8;

      for (let round = 0; round < rounds; round += 1) {
        const operations = worlds.flatMap((world, index) => [
          Login.execute(
            adapter.userWork,
            adapter.users,
            adapter.credentials,
            adapter.memberships,
            adapter.companies,
            adapter.sessions,
            hasher,
            adapter.tokens,
            adapter.ids,
            fixedClock(T0),
            {
              email: world.user.email,
              password: PASSWORD,
              companyId: world.company.id,
              correlationId: `corr-login-${index}-${round}`,
            },
            undefined,
            writer,
          ),
          RenameCompany.execute(
            adapter.companies,
            adapter.memberships,
            adapter.users,
            adapter.roles,
            adapter.companyPermissions,
            CATALOG,
            adapter.companyWork,
            fixedClock(T0),
            {
              companyId: world.company.id,
              name: `Company ${index} r${round}`,
              actor: world.actor,
              correlationId: `corr-rename-${index}-${round}`,
            },
            writer,
          ),
        ]);
        const results = await Promise.allSettled(operations);

        assert.equal(
          results.filter((result) => result.status === "rejected").length,
          0,
          `round ${round}: ${deadlockReason(results)}`,
        );
      }

      const expected = worlds.length * rounds;

      assert.equal(
        await countWhere(pool, "security_audit", "action = 'login.succeeded'", []),
        expected,
      );
      assert.equal(
        await countWhere(pool, "security_audit", "action = 'company.renamed'", []),
        expected,
      );
    });
  },
);

integrationTest(
  "concurrent runLocked writers on the same company and user still serialize",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      const locks = [
        ["company", (work) => adapter.companyWork.runLocked(companyIdOf(company.id), work)],
        ["user", (work) => adapter.userWork.runLocked(userIdOf(user.id), work)],
      ];

      for (const [label, lock] of locks) {
        const order = [];
        const firstEntered = deferred();
        const release = deferred();
        const first = lock(async () => {
          order.push(`${label}-first-enters`);
          firstEntered.resolve();
          await release.promise;
          order.push(`${label}-first-commits`);
        });

        await firstEntered.promise;

        const second = lock(async () => {
          order.push(`${label}-second-enters`);
        });

        await pause(150);

        try {
          assert.deepEqual(
            order,
            [`${label}-first-enters`],
            `the second ${label} writer cannot enter while the first holds the lock`,
          );
        } finally {
          release.resolve();
        }

        await Promise.all([first, second]);

        assert.deepEqual(order, [
          `${label}-first-enters`,
          `${label}-first-commits`,
          `${label}-second-enters`,
        ]);
      }
    });
  },
);

test("lock constants keep writer-writer exclusion at FK-compatible strength", () => {
  assert.match(COMPANY_LOCK_SQL, /for no key update$/);
  assert.match(USER_LOCK_SQL, /for no key update$/);
});
