import assert from "node:assert/strict";

import {
  CompanySettings,
  PermissionCatalog,
  RenameCompany,
  UpdateCompanySettings,
  UpdateUserSettings,
  UserSettings,
} from "@pazos-dev/identity-core";

import { adapterOf } from "./helpers/adapter.mjs";
import { PG_ERROR, expectCode, integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  companyIdOf,
  fixedClock,
  membershipOf,
  seedCompany,
  seedPermission,
  seedRole,
  seedUser,
  userIdOf,
} from "./helpers/identity.mjs";

const KEY = "identity.company.settings.write";
const CATALOG = new PermissionCatalog([{ key: KEY, disableable: false }]);

function collectingAudit() {
  const entries = [];

  return {
    entries,
    async record(entry) {
      entries.push(entry);
    },
    of(action, result) {
      return entries.filter(
        (entry) => entry.action === action && (result === undefined || entry.result === result),
      );
    },
  };
}

async function seedCompanyActor(pool, { roleKeys = [KEY], membershipStatus } = {}) {
  const company = await seedCompany(pool);
  const user = await seedUser(pool);

  for (const key of new Set([KEY, ...roleKeys])) {
    await seedPermission(pool, key).catch(() => undefined);
  }

  const role = await seedRole(pool, {
    companyId: company.id,
    name: "Owner",
    isSystem: true,
    permissionKeys: roleKeys,
  });
  const membership = membershipOf({
    companyId: company.id,
    userId: user.id,
    roleIds: [role.id],
    status: membershipStatus,
  });

  return {
    company,
    user,
    role,
    membership,
    actor: {
      companyId: company.id,
      userId: user.id,
      membershipId: membership.id.value,
    },
  };
}

function updatingCompany(adapter, actor, patch, extra = {}) {
  return UpdateCompanySettings.execute(
    adapter.companies,
    adapter.memberships,
    adapter.users,
    adapter.roles,
    adapter.companyPermissions,
    CATALOG,
    adapter.companyWork,
    fixedClock(T0),
    {
      companyId: actor.actor.companyId,
      patch,
      actor: actor.actor,
      ...extra,
    },
    extra.audit,
  );
}

integrationTest("company and user settings round-trip through the jsonb columns", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const company = await seedCompany(pool);
    const user = await seedUser(pool);
    const companyId = companyIdOf(company.id);
    const userId = userIdOf(user.id);
    const companySettings = new CompanySettings({
      schemaVersion: 2,
      theme: "dark",
      colors: { primary: "#112233" },
      locale: "es-AR",
      logoUrl: "https://cdn.example.com/logo.png",
    });
    const userSettings = new UserSettings({
      schemaVersion: 2,
      theme: "light",
      locale: "en-US",
    });

    assert.equal(await adapter.companies.findSettings(companyId), null);
    assert.equal(await adapter.users.findSettings(userId), null);

    await adapter.companies.updateSettings(companyId, companySettings);
    await adapter.users.updateSettings(userId, userSettings);

    const storedCompany = await adapter.companies.findSettings(companyId);
    const storedUser = await adapter.users.findSettings(userId);

    assert.ok(storedCompany.equals(companySettings));
    assert.ok(storedUser.equals(userSettings));
    assert.deepEqual(storedCompany.toJSON(), companySettings.toJSON());
    assert.deepEqual(storedUser.toJSON(), userSettings.toJSON());

    const companyRow = await pool.query("select settings from company where id = $1", [company.id]);
    const userRow = await pool.query('select settings from "user" where id = $1', [user.id]);

    assert.deepEqual(companyRow.rows[0].settings, companySettings.toJSON());
    assert.deepEqual(userRow.rows[0].settings, userSettings.toJSON());
    assert.equal(
      Object.hasOwn(companyRow.rows[0].settings, "name"),
      false,
      "D15: the company name never lives in the jsonb",
    );
    assert.equal(
      await adapter.companies.findSettings(companyIdOf("00000000-0000-4000-8000-000000000099")),
      null,
    );
  });
});

integrationTest(
  "the jsonb domain rejects payloads that bypass validation and updates refuse a missing row",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const user = await seedUser(pool);
      const companyId = companyIdOf(company.id);
      const userId = userIdOf(user.id);

      await expectCode(
        adapter.companies.updateSettings(companyId, { toJSON: () => ({ theme: "dark" }) }),
        PG_ERROR.CHECK_VIOLATION,
        "the identity_settings domain rejects a jsonb without schemaVersion",
      );
      await expectCode(
        adapter.users.updateSettings(userId, {
          toJSON: () => ({ schemaVersion: 0, theme: "dark" }),
        }),
        PG_ERROR.CHECK_VIOLATION,
        "the identity_settings domain rejects schemaVersion zero",
      );
      await expectCode(
        adapter.companies.updateName(companyId, "  padded  "),
        PG_ERROR.CHECK_VIOLATION,
        "the company name check rejects an untrimmed name",
      );

      await assert.rejects(
        () =>
          adapter.companies.updateSettings(
            companyIdOf("00000000-0000-4000-8000-000000000099"),
            CompanySettings.empty(),
          ),
        (error) => {
          assert.equal(error.code, "RECORD_VANISHED");
          return true;
        },
      );
      await assert.rejects(
        () =>
          adapter.users.updateSettings(
            userIdOf("00000000-0000-4000-8000-000000000099"),
            UserSettings.empty(),
          ),
        (error) => {
          assert.equal(error.code, "RECORD_VANISHED");
          return true;
        },
      );
    });
  },
);

integrationTest(
  "renameCompany updates the name column and leaves the slug, status and settings untouched",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool, { catalog: CATALOG });
      const seeded = await seedCompanyActor(pool);
      const audit = collectingAudit();

      await adapter.memberships.insert(seeded.membership);
      await pool.query("update company set settings = $2::jsonb where id = $1", [
        seeded.company.id,
        JSON.stringify({ schemaVersion: 2, theme: "dark" }),
      ]);

      const result = await RenameCompany.execute(
        adapter.companies,
        adapter.memberships,
        adapter.users,
        adapter.roles,
        adapter.companyPermissions,
        CATALOG,
        adapter.companyWork,
        fixedClock(T0),
        {
          companyId: seeded.company.id,
          name: "  Nuevo Nombre  ",
          actor: seeded.actor,
          correlationId: "corr-rename",
        },
        audit,
      );

      assert.equal(result.company.name, "Nuevo Nombre");
      assert.equal(result.company.slug.value, seeded.company.slug);
      assert.equal(result.company.status, "active");
      assert.deepEqual(result.events, []);

      const { rows } = await pool.query(
        "select name, slug, status, settings from company where id = $1",
        [seeded.company.id],
      );

      assert.deepEqual(rows[0], {
        name: "Nuevo Nombre",
        slug: seeded.company.slug,
        status: "active",
        settings: { schemaVersion: 2, theme: "dark" },
      });
      assert.equal(audit.of("company.renamed", "accepted").length, 1);
      assert.equal(audit.of("company.renamed", "accepted")[0].correlationId, "corr-rename");

      await assert.rejects(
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
            companyId: seeded.company.id,
            name: "   ",
            actor: seeded.actor,
          },
          audit,
        ),
        (error) => {
          assert.equal(error.name, "InvalidCompanyNameError");
          return true;
        },
      );
      assert.equal(
        (await pool.query("select name from company where id = $1", [seeded.company.id])).rows[0]
          .name,
        "Nuevo Nombre",
      );
    });
  },
);

integrationTest(
  "renameCompany and updateCompanySettings deny an actor without the settings permission",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool, { catalog: CATALOG });
      const seeded = await seedCompanyActor(pool, { roleKeys: [] });
      const audit = collectingAudit();

      await adapter.memberships.insert(seeded.membership);

      await assert.rejects(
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
            companyId: seeded.company.id,
            name: "Denied",
            actor: seeded.actor,
            correlationId: "corr-rename-denied",
          },
          audit,
        ),
        (error) => {
          assert.equal(error.name, "PermissionDeniedError");
          return true;
        },
      );
      await assert.rejects(
        updatingCompany(adapter, seeded, { theme: "dark" }, { audit }),
        (error) => {
          assert.equal(error.name, "PermissionDeniedError");
          return true;
        },
      );

      const { rows } = await pool.query("select name, settings from company where id = $1", [
        seeded.company.id,
      ]);

      assert.deepEqual(rows[0], { name: seeded.company.name, settings: null });
      assert.equal(audit.of("company.renamed", "rejected").length, 1);
      assert.equal(audit.of("company.renamed", "rejected")[0].correlationId, "corr-rename-denied");
      assert.equal(audit.of("company.settings_updated", "rejected").length, 1);
    });
  },
);

integrationTest(
  "updateCompanySettings migrates v1, merges a partial patch and persists the jsonb",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool, { catalog: CATALOG });
      const seeded = await seedCompanyActor(pool);
      const audit = collectingAudit();

      await adapter.memberships.insert(seeded.membership);
      await pool.query("update company set settings = $2::jsonb where id = $1", [
        seeded.company.id,
        JSON.stringify({
          schemaVersion: 1,
          theme: "dark",
          colors: { primary: "#112233" },
          locale: "es",
          logoUrl: "https://example.com/logo.png",
        }),
      ]);

      const result = await updatingCompany(
        adapter,
        seeded,
        { theme: "light" },
        { correlationId: "corr-settings", audit },
      );

      assert.deepEqual(result.settings.toJSON(), {
        schemaVersion: 2,
        theme: "light",
        colors: { primary: "#112233" },
        locale: "es",
        logoUrl: "https://example.com/logo.png",
      });
      const { rows } = await pool.query("select settings from company where id = $1", [
        seeded.company.id,
      ]);

      assert.deepEqual(rows[0].settings, result.settings.toJSON());
      assert.equal(audit.of("company.settings_updated", "accepted").length, 1);
      assert.equal(
        audit.of("company.settings_updated", "accepted")[0].correlationId,
        "corr-settings",
      );

      await assert.rejects(updatingCompany(adapter, seeded, { name: "Acme" }), (error) => {
        assert.equal(error.name, "UnknownCompanySettingsKeyError");
        return true;
      });
      await assert.rejects(
        updatingCompany(adapter, seeded, { logoUrl: `https://example.com/${"a".repeat(4200)}` }),
        (error) => {
          assert.equal(error.name, "CompanySettingsTooLargeError");
          return true;
        },
      );
      assert.deepEqual(
        (await pool.query("select settings from company where id = $1", [seeded.company.id]))
          .rows[0].settings,
        result.settings.toJSON(),
        "a rejected patch does not touch the stored jsonb",
      );
    });
  },
);

integrationTest(
  "updateCompanySettings rejects a stored future schemaVersion without overwriting it",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool, { catalog: CATALOG });
      const seeded = await seedCompanyActor(pool);

      await adapter.memberships.insert(seeded.membership);
      await pool.query("update company set settings = $2::jsonb where id = $1", [
        seeded.company.id,
        JSON.stringify({ schemaVersion: 3, theme: "dark" }),
      ]);

      await assert.rejects(updatingCompany(adapter, seeded, { theme: "light" }), (error) => {
        assert.equal(error.name, "UnsupportedCompanySettingsSchemaVersionError");
        return true;
      });
      assert.deepEqual(
        (await pool.query("select settings from company where id = $1", [seeded.company.id]))
          .rows[0].settings,
        { schemaVersion: 3, theme: "dark" },
      );
    });
  },
);

integrationTest(
  "concurrent company settings patches serialize on the company row and keep untouched fields",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool, { catalog: CATALOG });
      const seeded = await seedCompanyActor(pool);

      await adapter.memberships.insert(seeded.membership);

      const results = await Promise.all([
        updatingCompany(adapter, seeded, { theme: "dark" }),
        updatingCompany(adapter, seeded, { locale: "es-AR" }),
        updatingCompany(adapter, seeded, { colors: { accent: "#00FF00" } }),
      ]);

      assert.equal(results.length, 3);
      const stored = await adapter.companies.findSettings(companyIdOf(seeded.company.id));

      assert.deepEqual(stored.toJSON(), {
        schemaVersion: 2,
        theme: "dark",
        colors: { accent: "#00ff00" },
        locale: "es-AR",
      });
    });
  },
);

integrationTest(
  "updateUserSettings persists self-service patches, migrates v1 and rejects another user",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const user = await seedUser(pool);
      const other = await seedUser(pool, { email: "other@example.com" });
      const audit = collectingAudit();

      await pool.query('update "user" set settings = $2::jsonb where id = $1', [
        user.id,
        JSON.stringify({ schemaVersion: 1, theme: "light" }),
      ]);

      const first = await UpdateUserSettings.execute(
        adapter.userWork,
        adapter.users,
        fixedClock(T0),
        {
          userId: user.id,
          actorUserId: user.id,
          patch: { locale: "pt-BR" },
          correlationId: "corr-user-settings",
        },
        audit,
      );

      assert.deepEqual(first.settings.toJSON(), {
        schemaVersion: 2,
        theme: "light",
        locale: "pt-BR",
      });

      const second = await UpdateUserSettings.execute(
        adapter.userWork,
        adapter.users,
        fixedClock(T0),
        {
          userId: user.id,
          actorUserId: user.id,
          patch: { theme: "dark" },
        },
        audit,
      );

      assert.deepEqual(second.settings.toJSON(), {
        schemaVersion: 2,
        theme: "dark",
        locale: "pt-BR",
      });

      const row = await pool.query('select settings from "user" where id = $1', [user.id]);

      assert.deepEqual(row.rows[0].settings, second.settings.toJSON());
      assert.equal(audit.of("user.settings_updated", "accepted").length, 2);
      assert.equal(
        audit.of("user.settings_updated", "accepted")[0].correlationId,
        "corr-user-settings",
      );

      await assert.rejects(
        UpdateUserSettings.execute(
          adapter.userWork,
          adapter.users,
          fixedClock(T0),
          {
            userId: other.id,
            actorUserId: user.id,
            patch: { theme: "light" },
            correlationId: "corr-self-denied",
          },
          audit,
        ),
        (error) => {
          assert.equal(error.name, "UserSettingsSelfOnlyError");
          return true;
        },
      );

      const otherRow = await pool.query('select settings from "user" where id = $1', [other.id]);

      assert.equal(otherRow.rows[0].settings, null);
      assert.equal(audit.of("user.settings_updated", "rejected").length, 1);
      assert.equal(
        audit.of("user.settings_updated", "rejected")[0].correlationId,
        "corr-self-denied",
      );
    });
  },
);

integrationTest(
  "concurrent user settings patches serialize on the user row and keep untouched fields",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const user = await seedUser(pool);

      await Promise.all([
        UpdateUserSettings.execute(adapter.userWork, adapter.users, fixedClock(T0), {
          userId: user.id,
          actorUserId: user.id,
          patch: { theme: "dark", locale: "es" },
        }),
        UpdateUserSettings.execute(adapter.userWork, adapter.users, fixedClock(T0), {
          userId: user.id,
          actorUserId: user.id,
          patch: { locale: "en-US" },
        }),
      ]);

      const stored = await adapter.users.findSettings(userIdOf(user.id));

      assert.equal(stored.schemaVersion, 2);
      assert.equal(stored.theme, "dark");
      assert.equal(stored.locale, "en-US");
    });
  },
);
