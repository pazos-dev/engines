import assert from "node:assert/strict";

import { Company } from "@pazos-dev/identity-core";

import { PgCompanyRepository, PgCompanyUnitOfWork, PgDatabase } from "../dist/index.js";
import { PG_ERROR, expectCode, integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  companyIdOf,
  deferred,
  pause,
  seedCompany,
  settlesWithin,
  slugOf,
  uuid,
} from "./helpers/identity.mjs";

// D16 y D24 en el motor de verdad: `runLocked` tiene que tomar `SELECT id FROM company WHERE id = $1 FOR
// UPDATE` **antes** del trabajo. Ninguna prueba de dominio puede ver la diferencia entre un bloqueo y una
// transaccion sin bloqueo —el resultado es el mismo cuando no hay concurrencia—, asi que aca se mira la
// base: primero que la fila quede bloqueada, despues que el segundo llamador espere.

const unitOfWorkOf = (pool) => new PgCompanyUnitOfWork(new PgDatabase(pool));

integrationTest("runLocked holds the company row before the work runs", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const company = await seedCompany(pool);
    const unitOfWork = unitOfWorkOf(pool);

    await unitOfWork.runLocked(companyIdOf(company.id), async () => {
      const other = await pool.connect();

      try {
        // `nowait` convierte "estaria esperando" en un codigo: si la fila no estuviera bloqueada por la
        // transaccion del trabajo, esta sentencia pasaria.
        await expectCode(
          other.query("select id from company where id = $1 for update nowait", [company.id]),
          PG_ERROR.LOCK_NOT_AVAILABLE,
          "el trabajo corre con la fila de la compania bloqueada (D16, D24)",
        );
      } finally {
        other.release();
      }
    });
  });
});

integrationTest("runLocked makes the second caller wait until the first one commits", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const company = await seedCompany(pool);
    const unitOfWork = unitOfWorkOf(pool);
    const companyId = companyIdOf(company.id);
    const order = [];
    const firstEntered = deferred();
    const release = deferred();

    const first = unitOfWork.runLocked(companyId, async () => {
      order.push("first");
      firstEntered.resolve();
      await release.promise;
      order.push("first-committed");
    });

    await firstEntered.promise;

    const second = unitOfWork.runLocked(companyId, async () => {
      order.push("second");
    });

    await pause(250);

    try {
      assert.deepEqual(
        order,
        ["first"],
        "el segundo runLocked no puede entrar mientras el primero tiene la compania bloqueada",
      );
    } finally {
      // El primero tiene que soltar la compania aunque la asercion falle: si no, la conexion queda
      // tomada y el pool no se puede cerrar.
      release.resolve();
    }

    await Promise.all([first, second]);

    assert.deepEqual(
      order,
      ["first", "first-committed", "second"],
      "el segundo entra recien cuando el primero commiteo",
    );
  });
});

integrationTest("run does not serialize, which is why runLocked exists", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const unitOfWork = unitOfWorkOf(pool);
    const order = [];
    const firstEntered = deferred();
    const secondEntered = deferred();
    const release = deferred();

    const first = unitOfWork.run(async () => {
      order.push("first");
      firstEntered.resolve();
      await release.promise;
      order.push("first-committed");
    });

    await firstEntered.promise;

    const second = unitOfWork.run(async () => {
      order.push("second");
      secondEntered.resolve();
    });

    try {
      assert.equal(
        await settlesWithin(secondEntered.promise),
        true,
        "run es atomicidad y nada mas: no toma el bloqueo de la compania",
      );
    } finally {
      release.resolve();
    }
    await Promise.all([first, second]);

    assert.deepEqual(order, ["first", "second", "first-committed"]);
  });
});

integrationTest("runLocked refuses a company that has no row and never runs the work", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const unitOfWork = unitOfWorkOf(pool);
    let ran = false;

    await assert.rejects(
      () =>
        unitOfWork.runLocked(companyIdOf(uuid()), async () => {
          ran = true;
        }),
      (error) => {
        assert.equal(error.code, "COMPANY_NOT_LOCKABLE");
        assert.equal(error.name, "CompanyNotLockableError");
        return true;
      },
      "un FOR UPDATE que no bloqueo nada no puede pasar en silencio",
    );

    assert.equal(ran, false, "el trabajo no corre sin bloqueo");
  });
});

integrationTest("run rolls back the writes of a work that throws", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const unitOfWork = unitOfWorkOf(pool);
    const companies = new PgCompanyRepository(new PgDatabase(pool));
    const doomed = companyIdOf(uuid());

    await assert.rejects(() =>
      unitOfWork.run(async () => {
        await companies.insert(
          new Company({ id: doomed, name: "Doomed", slug: slugOf("doomed-company") }),
        );

        throw new Error("the work failed after writing");
      }),
    );

    assert.equal(
      await companies.findById(doomed),
      null,
      "lo escrito antes del error no quedo guardado",
    );
  });
});

integrationTest("run commits what the work wrote when it does not throw", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const companies = new PgCompanyRepository(new PgDatabase(pool));
    const kept = companyIdOf(uuid());

    await unitOfWorkOf(pool).run(() =>
      companies.insert(new Company({ id: kept, name: "Kept", slug: slugOf("kept-company") })),
    );

    const stored = await companies.findById(kept);

    assert.ok(stored instanceof Company);
    assert.equal(stored.id.value, kept.value);
  });
});
