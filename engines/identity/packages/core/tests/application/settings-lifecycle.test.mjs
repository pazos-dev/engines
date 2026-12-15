import assert from "node:assert/strict";
import test from "node:test";

import {
  CompanySettings,
  PermissionCatalog,
  RenameCompany,
  UpdateCompanySettings,
  UpdateUserSettings,
  UserSettings,
} from "../../dist/index.js";
import { createAuditWriter } from "./audit-fakes.mjs";
import {
  buildRole,
  createCompanyPermissionRepository,
  createRoleRepository,
} from "./authorization-fakes.mjs";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import { buildUser, createClock, createUserRepository, createUserUnitOfWork } from "./fakes.mjs";
import { assertNoForbiddenFields } from "./event-assertions.mjs";

const COMPANY = "company-1";
const USER = "user-1";
const MEMBERSHIP = "membership-1";
const ROLE = "r-owner";
const KEY = "identity.company.settings.write";
const NOW = new Date("2024-05-01T00:00:00.000Z");

const CATALOG = new PermissionCatalog([{ key: KEY, disableable: false }]);

function setup({
  roleKeys = [KEY],
  membershipStatus,
  companySettings = new Map(),
  userSettings = new Map(),
  users = [buildUser({ id: USER })],
} = {}) {
  const journal = [];
  const baseAudit = createAuditWriter();
  const audit = {
    ...baseAudit,
    async record(entry) {
      journal.push(`audit:${entry.result}:${entry.action}`);
      return baseAudit.record(entry);
    },
  };
  const memberships = createMembershipRepository(
    [
      buildMembership({
        id: MEMBERSHIP,
        companyId: COMPANY,
        userId: USER,
        roleIds: [ROLE],
        status: membershipStatus,
      }),
    ],
    { journal },
  );
  const roles = createRoleRepository(
    [buildRole({ id: ROLE, companyId: COMPANY, name: "owner", permissionKeys: roleKeys })],
    { memberships },
  );
  const world = {
    audit,
    journal,
    clock: createClock(NOW),
    memberships,
    roles,
    companyPermissions: createCompanyPermissionRepository(),
    catalog: CATALOG,
    companies: createCompanyRepository(
      [buildCompany({ id: COMPANY, name: "Acme", slug: "acme" })],
      {
        journal,
        settings: companySettings,
      },
    ),
    unitOfWork: createCompanyUnitOfWork({ journal }),
    users: createUserRepository(users, { journal, settings: userSettings }),
    userWork: createUserUnitOfWork({ journal }),
    actor: { companyId: COMPANY, userId: USER, membershipId: MEMBERSHIP },
  };

  world.rename = (input = {}) =>
    RenameCompany.execute(
      world.companies,
      world.memberships,
      world.users,
      world.roles,
      world.companyPermissions,
      world.catalog,
      world.unitOfWork,
      world.clock,
      {
        companyId: COMPANY,
        name: "Renamed Co",
        actor: world.actor,
        ...input,
      },
      world.audit,
    );

  world.updateCompanySettings = (patch, input = {}) =>
    UpdateCompanySettings.execute(
      world.companies,
      world.memberships,
      world.users,
      world.roles,
      world.companyPermissions,
      world.catalog,
      world.unitOfWork,
      world.clock,
      {
        companyId: COMPANY,
        patch,
        actor: world.actor,
        ...input,
      },
      world.audit,
    );

  world.updateUserSettings = (input = {}) =>
    UpdateUserSettings.execute(
      world.userWork,
      world.users,
      world.clock,
      {
        userId: USER,
        actorUserId: USER,
        patch: { theme: "dark" },
        ...input,
      },
      world.audit,
    );

  return world;
}

function assertClean(entries) {
  for (const entry of entries) {
    assertNoForbiddenFields(entry);
  }
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name, `expected ${name}, got ${error.name}: ${error.message}`);
    return true;
  });
}

test("renameCompany updates the name under the company lock and leaves slug, status and settings alone", async () => {
  const settings = new Map([[COMPANY, new CompanySettings({ schemaVersion: 2, theme: "dark" })]]);
  const world = setup({ companySettings: settings });

  const result = await world.rename({ correlationId: "corr-rename" });

  assert.equal(result.company.name, "Renamed Co");
  assert.equal(result.company.slug.value, "acme");
  assert.equal(result.company.status, "active");
  assert.deepEqual(result.events, []);
  assert.equal(world.companies.byId(COMPANY).name, "Renamed Co");
  assert.equal(world.companies.byId(COMPANY).slug.value, "acme");
  assert.equal(world.companies.calls.updateName, 1);
  assert.equal(world.companies.calls.update, 0);
  assert.deepEqual(world.companies.settingsOf(COMPANY).toJSON(), {
    schemaVersion: 2,
    theme: "dark",
  });

  const accepted = world.audit.of("company.renamed", "accepted");
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].actorUserId, USER);
  assert.equal(accepted[0].companyId, COMPANY);
  assert.equal(accepted[0].resourceType, "company");
  assert.equal(accepted[0].resourceId, COMPANY);
  assert.equal(accepted[0].correlationId, "corr-rename");
  assert.equal(accepted[0].occurredAt, NOW.getTime());
  assert.ok(
    world.journal.indexOf(`audit:accepted:company.renamed`) <
      world.journal.indexOf(`unlock:${COMPANY}`),
    "the accepted audit shares the business transaction",
  );
  assertClean(world.audit.entries);
});

test("renameCompany validates the name with the domain rule and writes nothing on failure", async () => {
  const world = setup();

  for (const [name, errorName] of [
    ["", "InvalidCompanyNameError"],
    ["   ", "InvalidCompanyNameError"],
    ["a".repeat(121), "CompanyNameTooLongError"],
  ]) {
    await rejectsWith(world.rename({ name }), errorName);
  }

  assert.equal(world.companies.calls.updateName, 0);
  assert.equal(world.companies.byId(COMPANY).name, "Acme");
  assert.equal(world.audit.of("company.renamed", "accepted").length, 0);
});

test("renameCompany denies an actor without identity.company.settings.write and audits it outside the lock", async () => {
  const world = setup({ roleKeys: [] });

  await rejectsWith(world.rename({ correlationId: "corr-denied" }), "PermissionDeniedError");

  assert.equal(world.companies.calls.updateName, 0);
  assert.equal(world.companies.byId(COMPANY).name, "Acme");
  const rejected = world.audit.of("company.renamed", "rejected");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].actorUserId, USER);
  assert.equal(rejected[0].companyId, COMPANY);
  assert.equal(rejected[0].correlationId, "corr-denied");
  assert.ok(
    world.journal.indexOf(`audit:rejected:company.renamed`) >
      world.journal.indexOf(`unlock:${COMPANY}`),
    "the rejected audit is written outside the failed transaction",
  );
});

test("renameCompany rejects an inactive actor membership and a missing actor context", async () => {
  const inactive = setup({ membershipStatus: "suspended" });

  await rejectsWith(inactive.rename(), "ActorMembershipInactiveError");
  assert.equal(inactive.companies.calls.updateName, 0);
  assert.equal(inactive.audit.of("company.renamed", "rejected").length, 1);

  const missing = setup();

  await rejectsWith(missing.rename({ actor: null }), "ActorContextRequiredError");
  assert.equal(missing.companies.calls.updateName, 0);
  assert.equal(missing.audit.of("company.renamed", "rejected").length, 1);
});

test("updateCompanySettings merges a partial patch over the stored settings inside the company lock", async () => {
  const stored = new CompanySettings({
    schemaVersion: 2,
    theme: "dark",
    colors: { primary: "#112233" },
    locale: "es",
    logoUrl: "https://example.com/logo.png",
  });
  const world = setup({ companySettings: new Map([[COMPANY, stored]]) });

  const result = await world.updateCompanySettings(
    { theme: "light" },
    { correlationId: "corr-settings" },
  );

  assert.equal(result.settings.schemaVersion, 2);
  assert.equal(result.settings.theme, "light");
  assert.deepEqual(result.settings.colors, { primary: "#112233" });
  assert.equal(result.settings.locale, "es");
  assert.equal(result.settings.logoUrl, "https://example.com/logo.png");
  assert.deepEqual(result.events, []);
  assert.deepEqual(world.companies.settingsOf(COMPANY).toJSON(), result.settings.toJSON());
  assert.equal(world.companies.calls.findSettings, 1);
  assert.equal(world.companies.calls.updateSettings, 1);

  assert.ok(
    world.journal.indexOf(`lock:${COMPANY}`) < world.journal.indexOf("company.findSettings"),
  );
  assert.ok(
    world.journal.indexOf("company.updateSettings") <
      world.journal.indexOf(`audit:accepted:company.settings_updated`),
  );
  assert.ok(
    world.journal.indexOf(`audit:accepted:company.settings_updated`) <
      world.journal.indexOf(`unlock:${COMPANY}`),
  );

  const accepted = world.audit.of("company.settings_updated", "accepted");
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].actorUserId, USER);
  assert.equal(accepted[0].companyId, COMPANY);
  assert.equal(accepted[0].resourceId, COMPANY);
  assert.equal(accepted[0].correlationId, "corr-settings");
  assertClean(world.audit.entries);
});

test("updateCompanySettings starts from current empty settings when the column is null", async () => {
  const world = setup();

  const result = await world.updateCompanySettings({ locale: "ES-ar" });

  assert.deepEqual(result.settings.toJSON(), { schemaVersion: 2, locale: "es-AR" });
  assert.deepEqual(world.companies.settingsOf(COMPANY).toJSON(), {
    schemaVersion: 2,
    locale: "es-AR",
  });
});

test("updateCompanySettings rejects unknown keys, business fields, bad values, oversized payloads and future versions", async () => {
  const stored = new CompanySettings({ schemaVersion: 2, theme: "dark" });
  const world = setup({ companySettings: new Map([[COMPANY, stored]]) });

  await rejectsWith(
    world.updateCompanySettings({ name: "Acme" }),
    "UnknownCompanySettingsKeyError",
  );
  await rejectsWith(
    world.updateCompanySettings({ schemaVersion: 9 }),
    "UnknownCompanySettingsKeyError",
  );
  await rejectsWith(
    world.updateCompanySettings({ theme: "neon" }),
    "InvalidCompanySettingsThemeError",
  );
  await rejectsWith(
    world.updateCompanySettings({
      logoUrl: `https://example.com/${"a".repeat(4200)}`,
    }),
    "CompanySettingsTooLargeError",
  );

  assert.equal(world.companies.calls.updateSettings, 0);
  assert.deepEqual(world.companies.settingsOf(COMPANY).toJSON(), {
    schemaVersion: 2,
    theme: "dark",
  });
  assert.equal(world.audit.of("company.settings_updated", "accepted").length, 0);
});

test("updateCompanySettings denies an actor without the permission and rejects an inactive actor", async () => {
  const denied = setup({ roleKeys: [] });

  await rejectsWith(
    denied.updateCompanySettings({ theme: "light" }, { correlationId: "corr-denied" }),
    "PermissionDeniedError",
  );
  assert.equal(denied.companies.calls.updateSettings, 0);
  const rejected = denied.audit.of("company.settings_updated", "rejected");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].actorUserId, USER);
  assert.equal(rejected[0].companyId, COMPANY);
  assert.equal(rejected[0].correlationId, "corr-denied");
  assert.ok(
    denied.journal.indexOf("audit:rejected:company.settings_updated") >
      denied.journal.indexOf(`unlock:${COMPANY}`),
  );

  const inactive = setup({ membershipStatus: "suspended" });

  await rejectsWith(
    inactive.updateCompanySettings({ theme: "light" }),
    "ActorMembershipInactiveError",
  );
  assert.equal(inactive.companies.calls.updateSettings, 0);
  assert.equal(inactive.audit.of("company.settings_updated", "rejected").length, 1);
});

test("updateUserSettings patches only the caller's own settings under the user row lock", async () => {
  const stored = new UserSettings({ schemaVersion: 2, theme: "light", locale: "es" });
  const world = setup({ userSettings: new Map([[USER, stored]]) });

  const result = await world.updateUserSettings({
    patch: { theme: "dark" },
    correlationId: "corr-user-settings",
  });

  assert.equal(result.settings.schemaVersion, 2);
  assert.equal(result.settings.theme, "dark");
  assert.equal(result.settings.locale, "es");
  assert.deepEqual(result.events, []);
  assert.deepEqual(world.users.settingsOf(USER).toJSON(), result.settings.toJSON());
  assert.deepEqual(world.userWork.locks, [USER]);
  assert.ok(world.journal.indexOf(`lock:${USER}`) < world.journal.indexOf("user.findSettings"));
  assert.ok(
    world.journal.indexOf("user.updateSettings") <
      world.journal.indexOf("audit:accepted:user.settings_updated"),
  );
  assert.ok(
    world.journal.indexOf("audit:accepted:user.settings_updated") <
      world.journal.indexOf(`unlock:${USER}`),
  );

  const accepted = world.audit.of("user.settings_updated", "accepted");
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].actorUserId, USER);
  assert.equal(accepted[0].resourceType, "user");
  assert.equal(accepted[0].resourceId, USER);
  assert.equal(accepted[0].correlationId, "corr-user-settings");
  assertClean(world.audit.entries);
});

test("updateUserSettings rejects a target user that is not the authenticated actor", async () => {
  const world = setup({
    users: [buildUser({ id: USER }), buildUser({ id: "user-2", email: "beto@example.com" })],
  });

  await rejectsWith(
    world.updateUserSettings({
      userId: "user-2",
      actorUserId: USER,
      correlationId: "corr-self",
    }),
    "UserSettingsSelfOnlyError",
  );

  assert.equal(world.users.calls.updateSettings, 0);
  assert.equal(world.userWork.locks.length, 0);
  const rejected = world.audit.of("user.settings_updated", "rejected");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].actorUserId, USER);
  assert.equal(rejected[0].resourceId, "user-2");
  assert.equal(rejected[0].correlationId, "corr-self");
});

test("updateUserSettings rejects unknown keys and missing users without writing", async () => {
  const world = setup();

  await rejectsWith(
    world.updateUserSettings({ patch: { colors: { primary: "#000000" } } }),
    "UnknownUserSettingsKeyError",
  );
  assert.equal(world.users.calls.updateSettings, 0);

  const missing = setup({ users: [] });

  await rejectsWith(missing.updateUserSettings(), "UserNotFoundError");
  assert.equal(missing.users.calls.updateSettings, 0);
});
