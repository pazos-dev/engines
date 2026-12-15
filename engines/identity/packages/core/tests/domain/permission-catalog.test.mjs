import assert from "node:assert/strict";
import test from "node:test";

import {
  PermissionCatalog,
  PermissionCatalogError,
  PermissionKey,
  PermissionKeyError,
} from "../../dist/index.js";

const MANAGE = "identity.role.manage";
const READ = "inventory.stock.read";
const TRANSFER = "inventory.stock.transfer";

function aKey(value) {
  return new PermissionKey(value);
}

function aCatalog(definitions = []) {
  return new PermissionCatalog(definitions);
}

function aKeyError(name) {
  return (error) => {
    assert.ok(error instanceof PermissionKeyError, `unexpected error class ${error.name}`);
    assert.equal(error.name, name);
    return true;
  };
}

function aCatalogError(name) {
  return (error) => {
    assert.ok(error instanceof PermissionCatalogError, `unexpected error class ${error.name}`);
    assert.equal(error.name, name);
    return true;
  };
}

test("a permission key is lower case dotted segments and compares by value", () => {
  const key = aKey(MANAGE);

  assert.equal(key.value, MANAGE);
  assert.equal(key.toString(), MANAGE);
  assert.ok(key.equals(aKey(MANAGE)));
  assert.ok(!key.equals(aKey("identity.role.read")));
  assert.ok(Object.isFrozen(key));

  for (const value of ["a.b", "inventory.stock-level.read", "v2.items.read"]) {
    assert.equal(aKey(value).value, value);
  }

  const longestKey = `${"a".repeat(50)}.${"b".repeat(49)}`;

  assert.equal(longestKey.length, 100);
  assert.equal(aKey(longestKey).value, longestKey);
});

test("a permission key rejects anything that is not a lower case dotted key", () => {
  const rejected = [
    "",
    "   ",
    "identity",
    "identity.",
    ".identity.role",
    "identity..role",
    "Identity.Role.Manage",
    "identity role manage",
    " identity.role.manage",
    "identity.role.manage ",
    "identity.ro le.manage",
    null,
    undefined,
    7,
    {},
  ];

  for (const value of rejected) {
    assert.throws(() => aKey(value), aKeyError("InvalidPermissionKeyError"));
  }
});

test("a permission key has a length limit", () => {
  const tooLong = `${"a".repeat(60)}.${"b".repeat(40)}`;

  assert.equal(tooLong.length, 101);
  assert.throws(() => aKey(tooLong), aKeyError("PermissionKeyTooLongError"));
});

test("a catalog registers what the host supplies, sorted and frozen", () => {
  const catalog = aCatalog([{ key: TRANSFER }, { key: MANAGE }, { key: READ }]);

  assert.deepEqual(catalog.keys(), [MANAGE, READ, TRANSFER]);
  assert.ok(Object.isFrozen(catalog.keys()));
  assert.throws(() => catalog.keys().push("identity.user.read"), TypeError);
  assert.deepEqual(catalog.keys(), [MANAGE, READ, TRANSFER]);
  assert.ok(catalog.has(READ));
  assert.ok(catalog.has(aKey(READ)));
  assert.ok(!catalog.has("inventory.stock.write"));
});

test("require answers with the registered key and refuses an unknown one", () => {
  const catalog = aCatalog([{ key: READ }, { key: TRANSFER }]);

  const required = catalog.require(READ);

  assert.ok(required instanceof PermissionKey);
  assert.equal(required.value, READ);
  assert.equal(catalog.require(aKey(TRANSFER)).value, TRANSFER);
  assert.throws(
    () => catalog.require("inventory.stock.write"),
    aCatalogError("UnknownPermissionKeyError"),
  );
  assert.throws(() => catalog.require(null), aCatalogError("UnknownPermissionKeyError"));
});

test("only an absent disableable takes the default: present but invalid, null included, throws", () => {
  const catalog = aCatalog([
    { key: MANAGE },
    { key: READ, disableable: true },
    { key: TRANSFER, disableable: false },
  ]);

  assert.equal(catalog.canDisable(MANAGE), true);
  assert.equal(catalog.canDisable(READ), true);
  assert.equal(catalog.canDisable(TRANSFER), false);

  for (const disableable of [null, "true", 0, 1]) {
    assert.throws(
      () => aCatalog([{ key: READ, disableable }]),
      aCatalogError("InvalidPermissionDisableableError"),
    );
  }
});

test("a key declared not disableable is still registered: registering it is what makes it active", () => {
  const catalog = aCatalog([{ key: TRANSFER, disableable: false }]);

  assert.ok(catalog.has(TRANSFER));
  assert.deepEqual(catalog.keys(), [TRANSFER]);
  assert.equal(catalog.require(TRANSFER).value, TRANSFER);
  assert.equal(catalog.canDisable(TRANSFER), false);
});

test("a key that is not in the registry cannot be disabled", () => {
  const catalog = aCatalog([{ key: READ, replaces: "inventory.stock.list" }]);

  assert.equal(catalog.canDisable("inventory.stock.write"), false);
  assert.equal(catalog.canDisable("inventory.stock.list"), false);
  assert.equal(catalog.canDisable(null), false);
});

test("two definitions cannot claim the same key", () => {
  assert.throws(
    () => aCatalog([{ key: READ }, { key: READ, disableable: false }]),
    aCatalogError("DuplicatePermissionKeyError"),
  );
});

test("a retired key is not registered and points at its replacement", () => {
  const catalog = aCatalog([
    { key: READ, replaces: "inventory.stock.list" },
    { key: TRANSFER, replaces: "inventory.stock.move" },
  ]);

  assert.deepEqual(catalog.keys(), [READ, TRANSFER]);
  assert.ok(!catalog.has("inventory.stock.list"));

  const replacement = catalog.replacementFor("inventory.stock.list");

  assert.ok(replacement instanceof PermissionKey);
  assert.equal(replacement.value, READ);
  assert.equal(catalog.replacementFor(aKey("inventory.stock.move")).value, TRANSFER);
  assert.equal(catalog.replacementFor(READ), undefined);
  assert.equal(catalog.replacementFor("identity.user.read"), undefined);
  assert.equal(catalog.replacementFor(null), undefined);
});

test("a replaced key is retired, never current", () => {
  assert.throws(
    () => aCatalog([{ key: READ, replaces: TRANSFER }, { key: TRANSFER }]),
    aCatalogError("ReplacedPermissionKeyIsRegisteredError"),
  );
  assert.throws(
    () => aCatalog([{ key: TRANSFER }, { key: READ, replaces: TRANSFER }]),
    aCatalogError("ReplacedPermissionKeyIsRegisteredError"),
  );
  assert.throws(
    () => aCatalog([{ key: READ, replaces: READ }]),
    aCatalogError("ReplacedPermissionKeyIsRegisteredError"),
  );
});

test("only one definition may claim the same replacement", () => {
  assert.throws(
    () =>
      aCatalog([
        { key: READ, replaces: "inventory.stock.list" },
        { key: TRANSFER, replaces: "inventory.stock.list" },
      ]),
    aCatalogError("DuplicatePermissionReplacementError"),
  );
});

test("only an absent replaces leaves a key current: present but invalid, null included, throws", () => {
  assert.deepEqual(aCatalog([{ key: READ }]).keys(), [READ]);

  for (const replaces of [null, "identity", "", "Identity.Role.Manage", 7]) {
    assert.throws(
      () => aCatalog([{ key: READ, replaces }]),
      aKeyError("InvalidPermissionKeyError"),
    );
  }
});

test("a catalog needs a list of definitions", () => {
  for (const definitions of [undefined, null, {}, READ]) {
    assert.throws(
      () => new PermissionCatalog(definitions),
      aCatalogError("InvalidPermissionDefinitionsError"),
    );
  }

  assert.throws(() => aCatalog([null]), aCatalogError("InvalidPermissionDefinitionError"));
  assert.throws(() => aCatalog([READ]), aCatalogError("InvalidPermissionDefinitionError"));
  assert.deepEqual(aCatalog([]).keys(), []);
});

test("the catalog keeps its own copy of the definitions it was given", () => {
  const definitions = [{ key: READ }];
  const catalog = aCatalog(definitions);

  definitions.push({ key: TRANSFER });
  definitions[0].key = TRANSFER;

  assert.deepEqual(catalog.keys(), [READ]);
  assert.ok(!catalog.has(TRANSFER));
});
