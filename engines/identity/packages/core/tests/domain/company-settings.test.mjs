import assert from "node:assert/strict";
import test from "node:test";

import { CompanySettings, CompanySettingsError } from "../../dist/index.js";

const MAX_BYTES = 4096;
const CURRENT_VERSION = 2;

/** Lo que ocupa la forma sin logo, para armar un payload de un tamano exacto. */
const EMPTY_LOGO_BYTES = Buffer.byteLength(
  JSON.stringify({ schemaVersion: CURRENT_VERSION, logoUrl: "" }),
);
const LOGO_PREFIX = "https://example.com/";

function settings(props = {}) {
  return new CompanySettings({ schemaVersion: CURRENT_VERSION, ...props });
}

function logoUrlOfBytes(bytes) {
  return `${LOGO_PREFIX}${"a".repeat(bytes - EMPTY_LOGO_BYTES - LOGO_PREFIX.length)}`;
}

function assertSettingsError(error, name, pattern) {
  assert.ok(error instanceof CompanySettingsError, `${error} is not a CompanySettingsError`);
  assert.equal(error.name, name);
  if (pattern) {
    assert.match(error.message, pattern);
  }
  return true;
}

function assertInvalid(name, pattern) {
  return (error) => assertSettingsError(error, name, pattern);
}

test("a schema version is required and starts at one", () => {
  const invalid = [0, -1, 1.5, "1", null, true, Number.NaN, Number.POSITIVE_INFINITY];

  for (const schemaVersion of invalid) {
    assert.throws(
      () => new CompanySettings({ schemaVersion }),
      assertInvalid("InvalidCompanySettingsSchemaVersionError"),
      String(schemaVersion),
    );
  }

  assert.throws(
    () => new CompanySettings({}),
    assertInvalid("MissingCompanySettingsSchemaVersionError"),
  );
  assert.equal(
    new CompanySettings({ schemaVersion: CURRENT_VERSION }).schemaVersion,
    CURRENT_VERSION,
  );
  assert.throws(
    () => new CompanySettings({ schemaVersion: CURRENT_VERSION + 1 }),
    assertInvalid("UnsupportedCompanySettingsSchemaVersionError"),
  );
});

test("a company settings value keeps the presentational fields and nothing else", () => {
  const value = settings({
    theme: "dark",
    colors: { primary: "#0A0B0C", accent: "#FFAA00" },
    locale: "es-AR",
    logoUrl: "https://cdn.example.com/logo.png",
  });

  assert.equal(value.schemaVersion, CURRENT_VERSION);
  assert.equal(value.theme, "dark");
  assert.deepEqual(value.colors, { primary: "#0a0b0c", accent: "#ffaa00" });
  assert.equal(value.locale, "es-AR");
  assert.equal(value.logoUrl, "https://cdn.example.com/logo.png");
});

test("an absent optional field stays absent instead of taking a default", () => {
  const value = settings();

  assert.equal(value.theme, undefined);
  assert.equal(value.colors, undefined);
  assert.equal(value.locale, undefined);
  assert.equal(value.logoUrl, undefined);
  assert.deepEqual(value.toJSON(), { schemaVersion: CURRENT_VERSION });
  assert.deepEqual(Object.keys(value.toJSON()), ["schemaVersion"]);
});

test("a logo url with a real port is accepted", () => {
  const value = settings({ logoUrl: "https://cdn.example.com:8443/logo.png" });

  assert.equal(value.logoUrl, "https://cdn.example.com:8443/logo.png");
});

test("a present but invalid field is rejected, null included", () => {
  const cases = [
    [{ theme: "neon" }, "InvalidCompanySettingsThemeError"],
    [{ theme: null }, "InvalidCompanySettingsThemeError"],
    [{ theme: 1 }, "InvalidCompanySettingsThemeError"],
    [{ colors: null }, "InvalidCompanySettingsColorsError"],
    [{ colors: [] }, "InvalidCompanySettingsColorsError"],
    [{ colors: "#fff" }, "InvalidCompanySettingsColorsError"],
    [{ colors: { primary: "#fff" } }, "InvalidCompanySettingsColorError"],
    [{ colors: { accent: null } }, "InvalidCompanySettingsColorError"],
    [{ locale: null }, "InvalidCompanySettingsLocaleError"],
    [{ locale: "" }, "InvalidCompanySettingsLocaleError"],
    [{ locale: "es_AR" }, "InvalidCompanySettingsLocaleError"],
    [{ locale: "SPANISH" }, "InvalidCompanySettingsLocaleError"],
    [{ locale: "es-ARG" }, "InvalidCompanySettingsLocaleError"],
    [{ locale: 42 }, "InvalidCompanySettingsLocaleError"],
    [{ logoUrl: null }, "InvalidCompanySettingsLogoUrlError"],
    [{ logoUrl: "" }, "InvalidCompanySettingsLogoUrlError"],
    [{ logoUrl: "http://example.com/logo.png" }, "InvalidCompanySettingsLogoUrlError"],
    [{ logoUrl: "example.com/logo.png" }, "InvalidCompanySettingsLogoUrlError"],
    [{ logoUrl: "https://user:secret@example.com/logo.png" }, "InvalidCompanySettingsLogoUrlError"],
    [{ logoUrl: "https://cdn.example.com:99999/logo.png" }, "InvalidCompanySettingsLogoUrlError"],
    [{ logoUrl: "https://cdn.example.com:0/logo.png" }, "InvalidCompanySettingsLogoUrlError"],
    [{ logoUrl: "https://cdn.example.com:port/logo.png" }, "InvalidCompanySettingsLogoUrlError"],
  ];

  for (const [props, name] of cases) {
    assert.throws(() => settings(props), assertInvalid(name), JSON.stringify(props));
  }
});

test("an unknown key is rejected, so the company name is not a setting (D15)", () => {
  assert.throws(
    () => settings({ name: "Acme" }),
    assertInvalid("UnknownCompanySettingsKeyError", /name/),
  );
  assert.throws(
    () => settings({ colors: { secondary: "#ffffff" } }),
    assertInvalid("UnknownCompanySettingsColorKeyError", /secondary/),
  );
  assert.throws(
    () => CompanySettings.fromJSON({ schemaVersion: 1, name: "Acme" }),
    assertInvalid("UnknownCompanySettingsKeyError", /name/),
  );
});

test("a logo url keeps its case and is stored trimmed", () => {
  assert.equal(
    settings({ logoUrl: "  https://CDN.example.com/Logo.PNG  " }).logoUrl,
    "https://CDN.example.com/Logo.PNG",
  );
});

test("an empty colours object is a colour set with nothing in it, not an absent one", () => {
  const value = settings({ colors: {} });

  assert.deepEqual(value.colors, {});
  assert.deepEqual(value.toJSON(), { schemaVersion: CURRENT_VERSION, colors: {} });
  assert.ok(!value.equals(settings()));
});

test("a theme is one of the three known values", () => {
  for (const theme of ["light", "dark", "system"]) {
    assert.equal(settings({ theme }).theme, theme);
  }
});

test("a hex colour is stored in lower case so the persisted value is predictable", () => {
  assert.equal(settings({ colors: { primary: "#FFAA00" } }).colors.primary, "#ffaa00");
  assert.equal(settings({ colors: { primary: "#ffaa00" } }).colors.primary, "#ffaa00");
  assert.deepEqual(settings({ colors: { accent: "#00FF00" } }).colors, { accent: "#00ff00" });
  assert.ok(
    settings({ colors: { primary: "#FFAA00" } }).equals(
      settings({ colors: { primary: "#ffaa00" } }),
    ),
  );
});

test("a locale keeps the BCP-47-ish shape and is normalised to it", () => {
  for (const locale of ["es", "es-AR", "en-US", "pt-BR"]) {
    assert.equal(settings({ locale }).locale, locale);
  }

  assert.equal(settings({ locale: "ES-ar" }).locale, "es-AR");
  assert.equal(settings({ locale: " es " }).locale, "es");
});

test("a company settings value is frozen and compares by value", () => {
  const value = settings({ theme: "dark", locale: "es" });
  const withColors = settings({ colors: { primary: "#000000" } });

  assert.ok(Object.isFrozen(value));
  assert.ok(Object.isFrozen(withColors.colors));
  assert.throws(() => {
    value.theme = "light";
  }, TypeError);
  assert.throws(() => {
    withColors.colors.primary = "#ffffff";
  }, TypeError);

  assert.ok(value.equals(settings({ theme: "dark", locale: "es" })));
  assert.ok(!value.equals(settings({ theme: "light", locale: "es" })));
  assert.ok(!value.equals(settings({ theme: "dark" })));
  assert.ok(
    !value.equals(settings({ theme: "dark", locale: "es", logoUrl: "https://example.com/a.png" })),
  );
});

test("toJSON returns a fresh copy that cannot be written back into the value", () => {
  const value = settings({ theme: "dark", colors: { primary: "#000000" } });
  const json = value.toJSON();

  assert.notEqual(json, value.toJSON());
  assert.notEqual(json.colors, value.toJSON().colors);

  json.schemaVersion = 9;
  json.theme = "light";
  json.colors.primary = "#ffffff";

  assert.equal(value.schemaVersion, CURRENT_VERSION);
  assert.equal(value.theme, "dark");
  assert.equal(value.colors.primary, "#000000");
  assert.deepEqual(value.toJSON(), {
    schemaVersion: CURRENT_VERSION,
    theme: "dark",
    colors: { primary: "#000000" },
  });
});

test("a payload over four kilobytes is rejected at construction and at rehydration (D14)", () => {
  const exact = settings({ logoUrl: logoUrlOfBytes(MAX_BYTES - 3) });

  assert.equal(Buffer.byteLength(JSON.stringify(exact.toJSON())), MAX_BYTES - 3);

  assert.throws(
    () => settings({ logoUrl: logoUrlOfBytes(MAX_BYTES - 2) }),
    assertInvalid("CompanySettingsTooLargeError", /4096/),
  );
  assert.throws(
    () =>
      CompanySettings.fromJSON({
        schemaVersion: CURRENT_VERSION,
        logoUrl: logoUrlOfBytes(MAX_BYTES - 2),
      }),
    assertInvalid("CompanySettingsTooLargeError", /4096/),
  );
});

test("the four kilobyte cap counts utf-8 bytes, not characters", () => {
  const multiByte = `https://example.com/${"á".repeat(2040)}`;
  const json = JSON.stringify({ schemaVersion: CURRENT_VERSION, logoUrl: multiByte });

  assert.ok(json.length < MAX_BYTES);
  assert.ok(Buffer.byteLength(json) > MAX_BYTES);
  assert.throws(
    () => settings({ logoUrl: multiByte }),
    assertInvalid("CompanySettingsTooLargeError", /4096/),
  );
});

test("fromJSON rejects anything that is not a plain object", () => {
  const values = [null, undefined, [], "{}", 42, true, new Date(), settings()];

  for (const value of values) {
    assert.throws(
      () => CompanySettings.fromJSON(value),
      assertInvalid("InvalidCompanySettingsPayloadError"),
      String(value),
    );
  }
});

test("fromJSON rehydrates what toJSON wrote and rejects a bad persisted payload", () => {
  const value = settings({
    theme: "system",
    colors: { primary: "#112233" },
    locale: "en-US",
    logoUrl: "https://example.com/logo.png",
  });
  const rehydrated = CompanySettings.fromJSON(JSON.parse(JSON.stringify(value)));

  assert.ok(rehydrated.equals(value));
  assert.deepEqual(rehydrated.toJSON(), value.toJSON());

  assert.throws(
    () => CompanySettings.fromJSON({}),
    assertInvalid("MissingCompanySettingsSchemaVersionError"),
  );
  assert.throws(
    () => CompanySettings.fromJSON({ schemaVersion: 0 }),
    assertInvalid("InvalidCompanySettingsSchemaVersionError"),
  );
  assert.throws(
    () => CompanySettings.fromJSON({ schemaVersion: CURRENT_VERSION, theme: "neon" }),
    assertInvalid("InvalidCompanySettingsThemeError"),
  );
  assert.throws(
    () => CompanySettings.fromJSON({ schemaVersion: CURRENT_VERSION, colors: null }),
    assertInvalid("InvalidCompanySettingsColorsError"),
  );
  assert.throws(
    () => CompanySettings.fromJSON({ schemaVersion: CURRENT_VERSION, locale: "es-ARG" }),
    assertInvalid("InvalidCompanySettingsLocaleError"),
  );
});

test("v1 settings migrate to the current schema version and keep their fields (D42)", () => {
  const migrated = CompanySettings.fromJSON({
    schemaVersion: 1,
    theme: "dark",
    colors: { primary: "#FFAA00" },
    locale: "ES-ar",
    logoUrl: "https://cdn.example.com/logo.png",
  });

  assert.equal(migrated.schemaVersion, CURRENT_VERSION);
  assert.equal(migrated.theme, "dark");
  assert.deepEqual(migrated.colors, { primary: "#ffaa00" });
  assert.equal(migrated.locale, "es-AR");
  assert.equal(migrated.logoUrl, "https://cdn.example.com/logo.png");
  assert.equal(
    new CompanySettings({ schemaVersion: 1, theme: "light" }).schemaVersion,
    CURRENT_VERSION,
  );

  assert.throws(
    () => CompanySettings.fromJSON({ schemaVersion: CURRENT_VERSION + 1, theme: "dark" }),
    assertInvalid("UnsupportedCompanySettingsSchemaVersionError"),
  );
});

test("withPatch merges only the touched presentational fields and keeps the rest", () => {
  const current = settings({
    theme: "dark",
    colors: { primary: "#112233" },
    locale: "es",
    logoUrl: "https://example.com/logo.png",
  });
  const patched = current.withPatch({ theme: "light", colors: { accent: "#00FF00" } });

  assert.notEqual(patched, current);
  assert.equal(patched.schemaVersion, CURRENT_VERSION);
  assert.equal(patched.theme, "light");
  assert.deepEqual(patched.colors, { accent: "#00ff00" });
  assert.equal(patched.locale, "es");
  assert.equal(patched.logoUrl, "https://example.com/logo.png");
  assert.equal(current.theme, "dark");

  const cleared = current.withPatch({ theme: undefined });
  assert.equal(cleared.theme, undefined);
  assert.deepEqual(cleared.colors, { primary: "#112233" });
});

test("withPatch rejects unknown keys, business fields and patches over four kilobytes", () => {
  const current = settings({ theme: "dark" });

  for (const patch of [
    { name: "Acme" },
    { schemaVersion: 9 },
    { colors: { secondary: "#ffffff" } },
    null,
    [],
  ]) {
    assert.throws(
      () => current.withPatch(patch),
      (error) => {
        assert.ok(error instanceof CompanySettingsError);
        assert.ok(
          [
            "UnknownCompanySettingsKeyError",
            "UnknownCompanySettingsColorKeyError",
            "InvalidCompanySettingsPayloadError",
          ].includes(error.name),
          `unexpected error name ${error.name}`,
        );
        return true;
      },
      JSON.stringify(patch),
    );
  }

  assert.throws(
    () => current.withPatch({ theme: "neon" }),
    assertInvalid("InvalidCompanySettingsThemeError"),
  );
  assert.throws(
    () => current.withPatch({ logoUrl: logoUrlOfBytes(MAX_BYTES + 1) }),
    assertInvalid("CompanySettingsTooLargeError", /4096/),
  );
});
