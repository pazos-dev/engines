/** Contexto transaccional de la sesion, con un solo cliente en el pool y dos empresas (R6). */
import test from "node:test";
import assert from "node:assert/strict";
import { WorkOrderCommands, WorkOrderQueries } from "@pazos-dev/workorder-core";

import { PgSession, WorkOrderDb } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";
import { OPENED, PROMISED, other, scope } from "./support/environment.mjs";

const COMPANY = "select current_setting('app.company_id', true) as company";
const company = async (session) => (await session.query(COMPANY)).rows[0].company;

const withSession = (work) => withDatabase(({ app }) => work(new PgSession(app), app), { max: 1 });

const METHODS = ["transaction", "readTransaction"];

test("a callback left over from a transaction never reaches a later one", async () => {
  await withSession(async (session) => {
    for (const method of METHODS) {
      let fire;
      const gate = new Promise((resolve) => (fire = resolve));
      let late;
      let ran = false;
      await session[method](scope, async () => {
        late = (async () => {
          await gate;
          assert.equal(session.inTransaction, false);
          assert.equal(session.scope, null);
          assert.throws(() => session.requireScope(), { name: "CompanyScopeRequiredError" });
          await assert.rejects(company(session), { name: "CompanyScopeRequiredError" });
          for (const nested of METHODS) {
            await assert.rejects(
              session[nested](scope, async () => (ran = true)),
              { name: "CompanyScopeRequiredError" },
            );
          }
        })();
      });
      await session.transaction(other, async () => {
        fire();
        await late;
        assert.equal(await company(session), "c2");
      });
      assert.equal(ran, false);
    }
  });
});

test("a nested call joins its company; a read joins a write, never the reverse", async () => {
  await withSession(async (session) => {
    const joins = [
      ["transaction", "transaction"],
      ["transaction", "readTransaction"],
      ["readTransaction", "readTransaction"],
    ];
    for (const [outer, inner] of joins) {
      let ran = false;
      await session[outer](scope, async () => {
        assert.equal(await session[inner](scope, () => company(session)), "c1");
        await assert.rejects(
          session[inner](other, async () => (ran = true)),
          { name: "CompanyScopeMismatchError" },
        );
      });
      assert.equal(ran, false);
    }
    let ran = false;
    await session.readTransaction(scope, async () => {
      await assert.rejects(
        session.transaction(scope, async () => (ran = true)),
        { name: "TransactionModeMismatchError" },
      );
      assert.equal(await company(session), "c1");
    });
    assert.equal(ran, false);
  });
});

test("queries inside a command's unit of work see what it has not committed yet", async () => {
  await withDatabase(
    async ({ app }) => {
      const db = WorkOrderDb.fromSession(new PgSession(app), { clock: { now: () => OPENED } });
      await db.unitOfWork.run(scope, async () => {
        const { order } = await WorkOrderCommands.openOrder(db.unitOfWork, scope, {
          idempotencyKey: "open-1",
          type: "internal",
          description: "Reacondicionar",
          place: "Taller",
          promisedAt: PROMISED,
        });
        const history = await WorkOrderQueries.history(db.unitOfWork, scope, order.id);
        assert.deepEqual(
          history.map((entry) => entry.operation),
          ["open-order"],
        );
        assert.deepEqual(await db.listOutboxMessages(scope), []);
      });
    },
    { max: 1 },
  );
});

test("a client whose rollback fails is discarded, and the next company gets a clean one", async () => {
  await withSession(async (session, pool) => {
    // El corte del servidor tambien llega como evento del cliente tomado.
    pool.on("connect", (client) => client.on("error", () => {}));
    await assert.rejects(
      session.transaction(scope, async () => {
        await session.query("select pg_terminate_backend(pg_backend_pid())");
      }),
    );
    assert.equal(pool.totalCount, 0);
    assert.equal(await session.transaction(other, () => company(session)), "c2");
  });
});
