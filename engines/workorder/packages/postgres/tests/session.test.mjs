/** Contexto transaccional de la sesion, con un solo cliente en el pool y dos empresas (R6). */
import test from "node:test";
import assert from "node:assert/strict";

import { PgSession } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";
import { other, scope } from "./support/environment.mjs";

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

test("a nested call joins only a transaction of its own mode and company", async () => {
  await withSession(async (session) => {
    for (const [outer, inner] of [METHODS, METHODS.toReversed()]) {
      let ran = false;
      await session[outer](scope, async () => {
        await assert.rejects(
          session[inner](scope, async () => (ran = true)),
          { name: "TransactionModeMismatchError" },
        );
        assert.equal(await session[outer](scope, () => company(session)), "c1");
        await assert.rejects(
          session[outer](other, async () => (ran = true)),
          { name: "CompanyScopeMismatchError" },
        );
      });
      assert.equal(ran, false);
    }
  });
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
