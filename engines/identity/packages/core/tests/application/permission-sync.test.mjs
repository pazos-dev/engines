import assert from "node:assert/strict";
import test from "node:test";

import {
  CompanyId,
  PermissionCatalog,
  PermissionContext,
  SyncPermissions,
  UserId,
} from "../../dist/index.js";
import {
  createPermissionRepository,
  createPermissionUnitOfWork,
  storedPermission,
} from "./authorization-fakes.mjs";

// D28/D42: la sincronizacion del catalogo con la tabla `permission`. El plan lo prueba
// `permission-sync-plan.test.mjs` sin base; lo que se prueba aca es lo que el caso de uso agrega —que la
// lectura y la escritura compartan transaccion, que un plan vacio no escriba nada y que el renombre migre
// las asignaciones en la misma corrida—. La base de verdad la prueba el paquete postgres.

const READ = { key: "inventory.stock.read" };
const TRANSFER = { key: "inventory.stock.transfer" };
const MOVE = { key: "inventory.stock.move", replaces: "inventory.stock.transfer" };

function world({ catalog = [READ], rows = [], assignments = [] } = {}) {
  const journal = [];

  return {
    journal,
    catalog: new PermissionCatalog(catalog),
    permissions: createPermissionRepository(rows, { assignments, journal }),
    unitOfWork: createPermissionUnitOfWork({ journal }),
  };
}

function sync(state) {
  return SyncPermissions.execute(state.catalog, state.permissions, state.unitOfWork);
}

test("the first run over an empty table applies the plan of the catalog", async () => {
  const state = world({ catalog: [READ, { key: TRANSFER.key, disableable: false }] });

  const plan = await sync(state);

  assert.deepEqual(
    plan.insert.map((entry) => entry.key),
    ["inventory.stock.read", "inventory.stock.transfer"],
  );
  assert.equal(state.permissions.calls.apply, 1, "el plan se aplico una vez");
  assert.deepEqual(state.permissions.rows(), [
    { key: "inventory.stock.read", status: "active", disableable: true },
    { key: "inventory.stock.transfer", status: "active", disableable: false },
  ]);
});

test("the read of the table and the writes share one transaction (D28)", async () => {
  const state = world({ catalog: [READ] });

  await sync(state);

  assert.equal(state.unitOfWork.calls.run, 1, "una sola unidad de trabajo");
  assert.deepEqual(
    state.journal,
    ["transaction:open", "listStored", "apply", "transaction:close"],
    "la lectura del plan va adentro de la transaccion: leer afuera deja una ventana de carrera",
  );
});

test("a second run over a synced table plans nothing and writes nothing (D42)", async () => {
  const state = world({ catalog: [READ, TRANSFER] });

  await sync(state);

  const plan = await sync(state);

  assert.deepEqual(plan, { insert: [], update: [], retire: [], reassign: [] });
  assert.equal(state.permissions.calls.listStored, 2, "la segunda corrida leyo la tabla");
  assert.equal(
    state.permissions.calls.apply,
    1,
    "y no escribio: la sincronizacion en cada arranque no cuesta una fila",
  );
  assert.deepEqual(
    state.journal.slice(4),
    ["transaction:open", "listStored", "transaction:close"],
    "la segunda corrida tambien leyo adentro de su transaccion y no llamo a `apply`",
  );
});

test("a key the catalog no longer registers is retired and keeps its assignments (D21)", async () => {
  const state = world({
    catalog: [READ],
    rows: [storedPermission("inventory.stock.read"), storedPermission("inventory.stock.old")],
    assignments: [
      ["role-1", ["inventory.stock.read", "inventory.stock.old"]],
      ["role-2", ["inventory.stock.old"]],
    ],
  });

  const plan = await sync(state);

  assert.deepEqual(plan.retire, ["inventory.stock.old"]);
  assert.equal(plan.insert.length, 0, "retirar no es borrar y no se reinserta nada");
  assert.equal(state.permissions.row("inventory.stock.old").status, "retired");
  assert.deepEqual(
    state.permissions.keysOf("role-1"),
    ["inventory.stock.old", "inventory.stock.read"],
    "las asignaciones de la clave retirada se conservan: nada se borra (D21)",
  );
  assert.deepEqual(state.permissions.keysOf("role-2"), ["inventory.stock.old"]);

  // Y como el catalogo ya no la registra, la clave no concede nada ni se puede volver a asignar (D28):
  // el contexto la intersecta contra el catalogo y el catalogo responde que no la conoce.
  const context = new PermissionContext({
    companyId: new CompanyId("c-1"),
    userId: new UserId("u-1"),
    catalog: state.catalog,
    permissionKeys: state.permissions.keysOf("role-1"),
  });

  assert.equal(context.has("inventory.stock.old"), false, "una clave retirada no concede nada");
  assert.equal(context.has("inventory.stock.read"), true);
  assert.equal(state.catalog.has("inventory.stock.old"), false);
});

test("a rename migrates the assignments of the retired key in the same run (D28)", async () => {
  const state = world({
    catalog: [{ ...MOVE }, READ],
    rows: [storedPermission("inventory.stock.transfer"), storedPermission("inventory.stock.read")],
    assignments: [
      ["role-1", ["inventory.stock.transfer"]],
      ["role-2", ["inventory.stock.transfer", "inventory.stock.read"]],
    ],
  });

  const plan = await sync(state);

  assert.deepEqual(plan.reassign, [
    { from: "inventory.stock.transfer", to: "inventory.stock.move" },
  ]);
  assert.equal(
    state.permissions.calls.apply,
    1,
    "el renombre viaja en el mismo plan y la misma escritura",
  );
  assert.equal(state.permissions.row("inventory.stock.move").replaces, "inventory.stock.transfer");
  assert.equal(state.permissions.row("inventory.stock.transfer").status, "retired");
  assert.deepEqual(state.permissions.keysOf("role-1"), ["inventory.stock.move"]);
  assert.deepEqual(state.permissions.keysOf("role-2"), [
    "inventory.stock.move",
    "inventory.stock.read",
  ]);
});

test("a key that comes back to the catalog is reactivated", async () => {
  const state = world({
    catalog: [READ],
    rows: [storedPermission("inventory.stock.read", { status: "retired" })],
  });

  const plan = await sync(state);

  assert.deepEqual(plan.update, [
    { key: "inventory.stock.read", status: "active", disableable: true },
  ]);
  assert.equal(state.permissions.row("inventory.stock.read").status, "active");
});

test("a changed disableable flag is an update, not an insert", async () => {
  const state = world({
    catalog: [{ ...READ, disableable: false }],
    rows: [storedPermission("inventory.stock.read")],
  });

  const plan = await sync(state);

  assert.deepEqual(plan.update, [
    { key: "inventory.stock.read", status: "active", disableable: false },
  ]);
  assert.equal(plan.insert.length, 0);
  assert.equal(state.permissions.row("inventory.stock.read").disableable, false);
});

test("an empty catalog over an empty table syncs nothing at all", async () => {
  const state = world({ catalog: [] });

  const plan = await sync(state);

  assert.deepEqual(plan, { insert: [], update: [], retire: [], reassign: [] });
  assert.equal(state.permissions.calls.apply, 0);
});

test("a failing apply propagates and the transaction is closed, not swallowed", async () => {
  const state = world({ catalog: [READ] });

  state.permissions.apply = async () => {
    throw new Error("the write failed");
  };

  await assert.rejects(() => sync(state), /the write failed/);
  assert.deepEqual(state.journal, ["transaction:open", "listStored", "transaction:close"]);
});
