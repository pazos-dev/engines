import assert from "node:assert/strict";
import test from "node:test";

import { PermissionCatalog, PlanPermissionSync } from "../../dist/index.js";

const READ = { key: "inventory.stock.read" };
const TRANSFER = { key: "inventory.stock.transfer" };
const MOVE = { key: "inventory.stock.move", replaces: "inventory.stock.transfer" };

const CATALOG = new PermissionCatalog([READ, TRANSFER]);

function row(key, options = {}) {
  return { key, status: "active", disableable: true, ...options };
}

function plan(catalog, rows) {
  return PlanPermissionSync.execute(catalog, rows);
}

test("an empty catalog and an empty table plan nothing", () => {
  const result = plan(new PermissionCatalog([]), []);

  assert.deepEqual(result, { insert: [], update: [], retire: [], reassign: [] });
});

test("a key the table does not have is an insert with the disableable flag of the catalog", () => {
  const result = plan(new PermissionCatalog([READ, { ...TRANSFER, disableable: false }]), []);

  assert.deepEqual(result.insert, [
    { key: "inventory.stock.read", disableable: true },
    { key: "inventory.stock.transfer", disableable: false },
  ]);
  assert.deepEqual(result.update, []);
  assert.deepEqual(result.retire, []);
  assert.deepEqual(result.reassign, []);
});

test("a table that already matches the catalog plans nothing (the sync is idempotent, D42)", () => {
  const result = plan(CATALOG, [row("inventory.stock.transfer"), row("inventory.stock.read")]);

  assert.deepEqual(result, { insert: [], update: [], retire: [], reassign: [] });
});

test("a key whose disableable flag changed is an update", () => {
  const result = plan(CATALOG, [
    row("inventory.stock.read"),
    row("inventory.stock.transfer", { disableable: false }),
  ]);

  assert.deepEqual(result.update, [
    { key: "inventory.stock.transfer", status: "active", disableable: true },
  ]);
  assert.deepEqual(result.insert, []);
});

test("a key the catalog no longer registers is retired, never deleted (D21)", () => {
  const result = plan(CATALOG, [row("inventory.stock.read"), row("inventory.stock.unknown")]);

  assert.deepEqual(result.retire, ["inventory.stock.unknown"]);
  assert.deepEqual(result.reassign, []);
});

test("a retired key that is still unregistered is not retired twice", () => {
  const result = plan(CATALOG, [row("inventory.stock.unknown", { status: "retired" })]);

  assert.deepEqual(result.retire, []);
});

test("a key that comes back to the catalog reactivates its existing row", () => {
  const result = plan(CATALOG, [
    row("inventory.stock.read", { status: "retired" }),
    row("inventory.stock.transfer"),
  ]);

  assert.deepEqual(result.update, [
    { key: "inventory.stock.read", status: "active", disableable: true },
  ]);
  assert.deepEqual(result.insert, []);
});

test("a rename inserts the new key, retires the old one and plans the reassignment (D28)", () => {
  const catalog = new PermissionCatalog([READ, MOVE]);
  const result = plan(catalog, [row("inventory.stock.read"), row("inventory.stock.transfer")]);

  assert.deepEqual(result.insert, [
    { key: "inventory.stock.move", disableable: true, replaces: "inventory.stock.transfer" },
  ]);
  assert.deepEqual(result.retire, ["inventory.stock.transfer"]);
  assert.deepEqual(result.reassign, [
    { from: "inventory.stock.transfer", to: "inventory.stock.move" },
  ]);
});

test("a rename whose new key was already synced only plans the migration of the assignments", () => {
  const catalog = new PermissionCatalog([READ, MOVE]);
  const result = plan(catalog, [
    row("inventory.stock.read"),
    row("inventory.stock.move"),
    row("inventory.stock.transfer", { status: "retired" }),
  ]);

  assert.deepEqual(result.insert, []);
  // La fila activa todavia no dice que reemplazo a la retirada: se corrige con un update.
  assert.deepEqual(result.update, [
    {
      key: "inventory.stock.move",
      status: "active",
      disableable: true,
      replaces: "inventory.stock.transfer",
    },
  ]);
  assert.deepEqual(result.retire, []);
  assert.deepEqual(result.reassign, [
    { from: "inventory.stock.transfer", to: "inventory.stock.move" },
  ]);
});

test("the migration of a retired key is planned again on every run until the row is gone", () => {
  const catalog = new PermissionCatalog([READ, MOVE]);
  const rows = [
    row("inventory.stock.read"),
    row("inventory.stock.move", { replaces: "inventory.stock.transfer" }),
    row("inventory.stock.transfer", { status: "retired" }),
  ];

  assert.deepEqual(plan(catalog, rows), {
    insert: [],
    update: [],
    retire: [],
    reassign: [{ from: "inventory.stock.transfer", to: "inventory.stock.move" }],
  });
});

test("the plan is frozen and sorted by key", () => {
  const catalog = new PermissionCatalog([
    { key: "inventory.stock.write" },
    { key: "contability.entry.write" },
    { key: "inventory.stock.read" },
  ]);

  const result = plan(catalog, []);

  assert.deepEqual(
    result.insert.map((entry) => entry.key),
    ["contability.entry.write", "inventory.stock.read", "inventory.stock.write"],
  );
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.insert), true);
  assert.equal(Object.isFrozen(result.retire), true);
});

test("two stored rows for the same key are refused instead of planned twice", () => {
  assert.throws(() => plan(CATALOG, [row("inventory.stock.read"), row("inventory.stock.read")]), {
    name: "DuplicateStoredPermissionKeyError",
  });
});

test("a stored row that is not a row is refused instead of guessed", () => {
  for (const stored of [
    null,
    "inventory.stock.read",
    { key: "inventory.stock.read", disableable: true },
    { key: "inventory.stock.read", status: "gone", disableable: true },
    { key: "inventory.stock.read", status: null, disableable: true },
    { key: "inventory.stock.read", status: "active", disableable: null },
    { key: "inventory.stock.read", status: "active", disableable: true, replaces: "" },
    { key: "", status: "active", disableable: true },
  ]) {
    assert.throws(() => plan(CATALOG, [stored]), {
      name: "InvalidStoredPermissionRowError",
    });
  }
});

test("the stored rows are refused as a whole when the list itself is not a list", () => {
  assert.throws(() => plan(CATALOG, undefined), { name: "InvalidStoredPermissionRowError" });
});
