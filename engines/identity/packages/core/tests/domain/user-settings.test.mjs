import assert from "node:assert/strict";
import test from "node:test";

import { UserSettings, UserSettingsError } from "../../dist/index.js";

const CURRENT_VERSION = 2;

function settings(props = {}) {
  return new UserSettings({ schemaVersion: CURRENT_VERSION, ...props });
}

function assertSettingsError(error, name, pattern) {
  assert.ok(error instanceof UserSettingsError, `${error} is not a UserSettingsError`);
  assert.equal(error.name, name);
  if (pattern) {
    assert.match(error.message, pattern);
  }
  return true;
}

function assertInvalid(name, pattern) {
  return (error) => assertSettingsError(error, name, pattern);
}

test("a user schema version is required and starts at one", () => {
  const invalid = [0, -1, 1.5, "1", null, true, Number.NaN, Number.POSITIVE_INFINITY];

  for (const schemaVersion of invalid) {
    assert.throws(
      () => new UserSettings({ schemaVersion }),
      assertInvalid("InvalidUserSettingsSchemaVersionError"),
      String(schemaVersion),
    );
  }

  assert.throws(() => new UserSettings({}), assertInvalid("MissingUserSettingsSchemaVersionError"));
  assert.equal(new UserSettings({ schemaVersion: CURRENT_VERSION }).schemaVersion, CURRENT_VERSION);
  assert.throws(
    () => new UserSettings({ schemaVersion: CURRENT_VERSION + 1 }),
    assertInvalid("UnsupportedUserSettingsSchemaVersionError"),
  );
});

test("a user settings value keeps its theme and its locale", () => {
  const value = settings({ theme: "light", locale: "en-US" });

  assert.equal(value.schemaVersion, CURRENT_VERSION);
  assert.equal(value.theme, "light");
  assert.equal(value.locale, "en-US");
  assert.deepEqual(value.toJSON(), {
    schemaVersion: CURRENT_VERSION,
    theme: "light",
    locale: "en-US",
  });
});

test("an absent optional field stays absent instead of taking a default", () => {
  const value = settings();

  assert.equal(value.theme, undefined);
  assert.equal(value.locale, undefined);
  assert.deepEqual(value.toJSON(), { schemaVersion: CURRENT_VERSION });
});

test("a present but invalid field is rejected, null included", () => {
  const cases = [
    [{ theme: "neon" }, "InvalidUserSettingsThemeError"],
    [{ theme: null }, "InvalidUserSettingsThemeError"],
    [{ theme: 1 }, "InvalidUserSettingsThemeError"],
    [{ locale: null }, "InvalidUserSettingsLocaleError"],
    [{ locale: "" }, "InvalidUserSettingsLocaleError"],
    [{ locale: "es_AR" }, "InvalidUserSettingsLocaleError"],
    [{ locale: "SPANISH" }, "InvalidUserSettingsLocaleError"],
    [{ locale: "es-ARG" }, "InvalidUserSettingsLocaleError"],
    [{ locale: 42 }, "InvalidUserSettingsLocaleError"],
  ];

  for (const [props, name] of cases) {
    assert.throws(() => settings(props), assertInvalid(name), JSON.stringify(props));
  }
});

test("a user settings value has no colours, no logo and no name (S12)", () => {
  for (const props of [
    { name: "Ana" },
    { colors: { primary: "#000000" } },
    { logoUrl: "https://example.com/logo.png" },
  ]) {
    assert.throws(
      () => settings(props),
      assertInvalid("UnknownUserSettingsKeyError", /name|colors|logoUrl/),
      JSON.stringify(props),
    );
  }

  assert.throws(
    () => UserSettings.fromJSON({ schemaVersion: 1, colors: { primary: "#000000" } }),
    assertInvalid("UnknownUserSettingsKeyError", /colors/),
  );
});

test("a theme is one of the three known values", () => {
  for (const theme of ["light", "dark", "system"]) {
    assert.equal(settings({ theme }).theme, theme);
  }
});

test("a locale keeps the BCP-47-ish shape and is normalised to it", () => {
  for (const locale of ["es", "es-AR", "en-US", "pt-BR"]) {
    assert.equal(settings({ locale }).locale, locale);
  }

  assert.equal(settings({ locale: "PT-br" }).locale, "pt-BR");
});

test("a user settings value is frozen and compares by value", () => {
  const value = settings({ theme: "dark", locale: "es" });

  assert.ok(Object.isFrozen(value));
  assert.throws(() => {
    value.locale = "en";
  }, TypeError);

  assert.ok(value.equals(settings({ theme: "dark", locale: "es" })));
  assert.ok(!value.equals(settings({ theme: "dark" })));
  assert.ok(!value.equals(settings({ locale: "es" })));
});

test("toJSON returns a fresh copy that cannot be written back into the value", () => {
  const value = settings({ theme: "dark", locale: "es" });
  const json = value.toJSON();

  assert.notEqual(json, value.toJSON());

  json.schemaVersion = 9;
  json.locale = "en";

  assert.equal(value.schemaVersion, CURRENT_VERSION);
  assert.equal(value.locale, "es");
  assert.deepEqual(value.toJSON(), {
    schemaVersion: CURRENT_VERSION,
    theme: "dark",
    locale: "es",
  });
});

test("fromJSON rejects anything that is not a plain object", () => {
  const values = [null, undefined, [], "{}", 42, true, new Date(), settings()];

  for (const value of values) {
    assert.throws(
      () => UserSettings.fromJSON(value),
      assertInvalid("InvalidUserSettingsPayloadError"),
      String(value),
    );
  }
});

test("fromJSON rehydrates what toJSON wrote and rejects a bad persisted payload", () => {
  const value = settings({ theme: "system", locale: "es-AR" });
  const rehydrated = UserSettings.fromJSON(JSON.parse(JSON.stringify(value)));

  assert.ok(rehydrated.equals(value));
  assert.deepEqual(rehydrated.toJSON(), value.toJSON());

  assert.throws(
    () => UserSettings.fromJSON({}),
    assertInvalid("MissingUserSettingsSchemaVersionError"),
  );
  assert.throws(
    () => UserSettings.fromJSON({ schemaVersion: "1" }),
    assertInvalid("InvalidUserSettingsSchemaVersionError"),
  );
  assert.throws(
    () => UserSettings.fromJSON({ schemaVersion: CURRENT_VERSION, theme: null }),
    assertInvalid("InvalidUserSettingsThemeError"),
  );
  assert.throws(
    () => UserSettings.fromJSON({ schemaVersion: CURRENT_VERSION, locale: 42 }),
    assertInvalid("InvalidUserSettingsLocaleError"),
  );
});

test("v1 user settings migrate to the current schema version and keep their fields (D42)", () => {
  const migrated = UserSettings.fromJSON({ schemaVersion: 1, theme: "dark", locale: "PT-br" });

  assert.equal(migrated.schemaVersion, CURRENT_VERSION);
  assert.equal(migrated.theme, "dark");
  assert.equal(migrated.locale, "pt-BR");
  assert.equal(new UserSettings({ schemaVersion: 1, locale: "es" }).schemaVersion, CURRENT_VERSION);

  assert.throws(
    () => UserSettings.fromJSON({ schemaVersion: CURRENT_VERSION + 1, theme: "dark" }),
    assertInvalid("UnsupportedUserSettingsSchemaVersionError"),
  );
});

test("withPatch merges only the touched fields and rejects unknown keys", () => {
  const current = settings({ theme: "dark", locale: "es" });
  const patched = current.withPatch({ theme: "light" });

  assert.notEqual(patched, current);
  assert.equal(patched.schemaVersion, CURRENT_VERSION);
  assert.equal(patched.theme, "light");
  assert.equal(patched.locale, "es");
  assert.equal(current.theme, "dark");
  assert.equal(current.withPatch({ locale: undefined }).locale, undefined);

  for (const patch of [{ name: "Ana" }, { colors: { primary: "#000000" } }, null, []]) {
    assert.throws(
      () => current.withPatch(patch),
      (error) => {
        assert.ok(error instanceof UserSettingsError);
        assert.ok(
          ["UnknownUserSettingsKeyError", "InvalidUserSettingsPayloadError"].includes(error.name),
          `unexpected error name ${error.name}`,
        );
        return true;
      },
      JSON.stringify(patch),
    );
  }

  assert.throws(
    () => current.withPatch({ theme: null }),
    assertInvalid("InvalidUserSettingsThemeError"),
  );
});
