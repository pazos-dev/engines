import assert from "node:assert/strict";

import {
  CompanyId,
  PermissionCatalog,
  PermissionContext,
  SyncPermissions,
  UserId,
} from "@pazos-dev/identity-core";

import { PgDatabase, PgPermissionRepository, PgPermissionUnitOfWork } from "../dist/index.js";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import { seedCompany, seedPermission, seedRole, uuid } from "./helpers/identity.mjs";

// D28/D42 contra PostgreSQL: la sincronizacion del catalogo con la tabla `permission`. La decision del
// plan ya esta probada sin base (`permission-sync-plan.test.mjs` en el core); lo que se prueba aca es lo
// que solo el motor puede mostrar: que la primera corrida siembra la tabla, que la segunda no escribe una
// sola fila, que una clave retirada conserva sus asignaciones y deja de conceder, que una clave que vuelve
// se reactiva y que un renombre migra `role_permission` en vez de perder la concesion.

const READ = { key: "inventory.stock.read" };
const TRANSFER = { key: "inventory.stock.transfer", disableable: false };
const MOVE = { key: "inventory.stock.move", replaces: "inventory.stock.transfer" };

function synchronizerOf(pool) {
  const database = new PgDatabase(pool);

  return {
    database,
    permissions: new PgPermissionRepository(database),
    unitOfWork: new PgPermissionUnitOfWork(database),
    catalogOf: (definitions) => new PermissionCatalog(definitions),
  };
}

function sync(synchronizer, definitions) {
  return SyncPermissions.execute(
    synchronizer.catalogOf(definitions),
    synchronizer.permissions,
    synchronizer.unitOfWork,
  );
}

async function permissionRows(pool) {
  const { rows } = await pool.query(
    "select key, status, disableable, replaces, updated_at from permission order by key",
  );

  return rows;
}

async function assignments(pool) {
  // El orden es por nombre del rol y no por `role_id`: los ids son uuid al azar, asi que ordenar por id
  // hacia que la lista esperada dependiera de que uuid salia primero. La prueba se ponia roja una de cada
  // dos corridas por el generador, no por la migracion.
  const { rows } = await pool.query(
    `select rp.role_id, rp.permission_key
     from role_permission rp
     join role r on r.company_id = rp.company_id and r.id = rp.role_id
     order by r.name, rp.permission_key`,
  );

  return rows;
}

integrationTest("the first run seeds the permission table with the catalog (D28)", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const synchronizer = synchronizerOf(pool);

    const plan = await sync(synchronizer, [READ, TRANSFER]);

    assert.deepEqual(
      plan.insert.map((entry) => entry.key),
      ["inventory.stock.read", "inventory.stock.transfer"],
    );
    assert.equal(plan.update.length + plan.retire.length + plan.reassign.length, 0);

    assert.deepEqual(
      (await permissionRows(pool)).map(({ updated_at: _updatedAt, ...row }) => row),
      [
        { key: "inventory.stock.read", status: "active", disableable: true, replaces: null },
        { key: "inventory.stock.transfer", status: "active", disableable: false, replaces: null },
      ],
      "cada clave registrada queda activa y con el disableable que declaro el host",
    );
  });
});

integrationTest("the second run over a synced table writes nothing at all (D42)", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const synchronizer = synchronizerOf(pool);

    await sync(synchronizer, [READ, TRANSFER]);

    const before = await permissionRows(pool);
    const plan = await sync(synchronizer, [READ, TRANSFER]);
    const after = await permissionRows(pool);

    assert.deepEqual(
      plan,
      { insert: [], update: [], retire: [], reassign: [] },
      "sobre una tabla ya sincronizada el plan esta vacio",
    );
    assert.deepEqual(after, before, "y ni `updated_at` se movio: no hubo una sola escritura");
  });
});

integrationTest(
  "a key the catalog drops is retired, keeps its assignments and grants nothing",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const synchronizer = synchronizerOf(pool);
      const company = await seedCompany(pool);

      // Las filas de `permission` van antes que las asignaciones: `role_permission.permission_key` tiene clave
      // foranea contra el catalogo.
      await seedPermission(pool, READ.key);
      await seedPermission(pool, TRANSFER.key);

      const role = await seedRole(pool, {
        companyId: company.id,
        name: "Stock",
        permissionKeys: [READ.key, TRANSFER.key],
      });

      await sync(synchronizer, [READ, TRANSFER]);

      // El host deja de registrar `transfer`: la clave se retira, no se borra.
      const plan = await sync(synchronizer, [READ]);

      assert.deepEqual(plan.retire, [TRANSFER.key]);
      assert.deepEqual(
        await assignments(pool),
        [
          { role_id: role.id, permission_key: READ.key },
          { role_id: role.id, permission_key: TRANSFER.key },
        ],
        "las asignaciones de la clave retirada se conservan (D21)",
      );

      const retired = (await permissionRows(pool)).find((row) => row.key === TRANSFER.key);

      assert.equal(retired.status, "retired", "la fila sigue ahi, retirada");

      // Y no concede nada: el contexto intersecta las claves del rol con el catalogo, que ya no la registra.
      const context = new PermissionContext({
        companyId: new CompanyId(company.id),
        userId: new UserId(uuid()),
        catalog: synchronizer.catalogOf([READ]),
        permissionKeys: [READ.key, TRANSFER.key],
      });

      assert.equal(context.has(TRANSFER.key), false, "una clave retirada no concede nada (D28)");
      assert.equal(context.has(READ.key), true, "y el resto sigue concediendo");

      // Tampoco se puede volver a asignar: no esta en el catalogo, y el alta de roles exige que lo este
      // (D17). El motor no necesita una regla aparte para eso.
      assert.equal(synchronizer.catalogOf([READ]).has(TRANSFER.key), false);
      assert.throws(() => synchronizer.catalogOf([READ]).require(TRANSFER.key));
    });
  },
);

integrationTest("a retired key that comes back to the catalog is reactivated", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const synchronizer = synchronizerOf(pool);

    await sync(synchronizer, [READ, TRANSFER]);
    await sync(synchronizer, [READ]);

    assert.equal(
      (await permissionRows(pool)).find((row) => row.key === TRANSFER.key).status,
      "retired",
    );

    const plan = await sync(synchronizer, [READ, TRANSFER]);
    const reactivated = (await permissionRows(pool)).find((row) => row.key === TRANSFER.key);

    assert.deepEqual(
      plan.update,
      [{ key: TRANSFER.key, status: "active", disableable: false }],
      "volver al catalogo es un update, no un alta",
    );
    assert.equal(reactivated.status, "active", "y la fila vuelve a conceder");
    assert.equal(reactivated.disableable, false, "con el disableable que el host declara hoy");
  });
});

integrationTest(
  "a rename migrates the assignments, including roles that already had the new key",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const synchronizer = synchronizerOf(pool);
      const company = await seedCompany(pool);

      await seedPermission(pool, TRANSFER.key);
      await seedPermission(pool, READ.key);

      const onlyOld = await seedRole(pool, {
        companyId: company.id,
        name: "Deposito",
        permissionKeys: [TRANSFER.key],
      });
      const both = await seedRole(pool, {
        companyId: company.id,
        name: "Deposito y lectura",
        permissionKeys: [TRANSFER.key, READ.key],
      });

      await sync(synchronizer, [READ, TRANSFER]);

      // El host renombra la clave: el registro declara `replaces` y el motor migra en la misma transaccion.
      const plan = await sync(synchronizer, [READ, MOVE]);

      assert.deepEqual(plan.reassign, [{ from: TRANSFER.key, to: MOVE.key }]);
      assert.deepEqual(
        await assignments(pool),
        [
          { role_id: onlyOld.id, permission_key: MOVE.key },
          { role_id: both.id, permission_key: MOVE.key },
          { role_id: both.id, permission_key: READ.key },
        ],
        "ninguna concesion se pierde y el unico (role_id, permission_key) no se rompe",
      );

      const rows = await permissionRows(pool);
      const moved = rows.find((row) => row.key === MOVE.key);
      const old = rows.find((row) => row.key === TRANSFER.key);

      assert.equal(moved.status, "active");
      assert.equal(moved.replaces, TRANSFER.key, "la clave nueva declara a quien reemplaza");
      assert.equal(
        moved.disableable,
        true,
        "el disableable es el que el host declara para la clave nueva",
      );
      assert.equal(old.status, "retired", "la vieja queda retirada, no borrada (D21)");

      // Segunda corrida: el `reassign` se repite a proposito —reintentar la migracion es lo que hace falta—
      // pero no mueve una sola fila.
      const before = await assignments(pool);
      const again = await sync(synchronizer, [READ, MOVE]);

      assert.deepEqual(again.reassign, [{ from: TRANSFER.key, to: MOVE.key }]);
      assert.deepEqual(await assignments(pool), before, "la migracion es idempotente");
    });
  },
);

integrationTest("a failed sync writes nothing: the plan applies in one transaction", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const synchronizer = synchronizerOf(pool);

    // Una restriccion de prueba rechaza una de las dos claves del plan, asi que la escritura falla en el
    // medio. Sin transaccion la otra fila quedaria escrita.
    await pool.query(
      "alter table permission add constraint test_reject_move check (key <> 'inventory.stock.move')",
    );

    await assert.rejects(
      () => sync(synchronizer, [READ, MOVE]),
      (error) => {
        assert.equal(error.code, "23514", "el motor rechazo la escritura");
        return true;
      },
    );

    assert.deepEqual(await permissionRows(pool), [], "no quedo media sincronizacion escrita");
  });
});

integrationTest("two synchronizations racing at startup both write the same catalog", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const synchronizer = synchronizerOf(pool);

    // El upsert del alta es lo que hace que el segundo no muera en el primario de `permission`: si el otro
    // proceso ya escribio la clave entre la lectura y la escritura, el que llega tarde la deja igual.
    const plans = await Promise.all([
      sync(synchronizer, [READ, TRANSFER]),
      sync(synchronizer, [READ, TRANSFER]),
    ]);

    assert.ok(
      plans.some((plan) => plan.insert.length === 2),
      "uno de los dos proceso tiene que haber sembrado el catalogo",
    );
    assert.deepEqual(
      (await permissionRows(pool)).map((row) => row.key),
      ["inventory.stock.read", "inventory.stock.transfer"],
      "la tabla quedo con el catalogo una sola vez",
    );
  });
});
