import test from "node:test";
import assert from "node:assert/strict";

import { CompanyScope } from "@pazos-dev/treasury-core";

import { withDatabase } from "./support/database.mjs";
import { createPostgresEnvironment } from "./support/environment.mjs";

const C1 = CompanyScope.from({ companyId: "c1" });
const C2 = CompanyScope.from({ companyId: "c2" });
const ONE_CLIENT = { appOptions: { max: 1 } };
const CLOSED = { name: "TransactionClosedError" };
const MODE_CONFLICT = { name: "TransactionModeConflictError" };
const CONTEXT_SQL =
  "select current_setting('app.company_id', true) as company, txid_current_if_assigned()::text as txid, now()::text as started";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

for (const method of ["transaction", "readTransaction"]) {
  for (const outcome of ["commit", "rollback"]) {
    test(`session: a task outliving ${method} (${outcome}) cannot use the reused client`, async () => {
      await withDatabase(async ({ app }) => {
        const { session } = createPostgresEnvironment(app);
        const gate = deferred();
        let survivor;

        const first = session[method](C1, async () => {
          survivor = (async () => {
            await gate.promise;
            assert.equal(session.inTransaction, false);
            assert.equal(session.scope, null);
            assert.throws(() => session.requireScope(), CLOSED);
            await assert.rejects(session.query(CONTEXT_SQL), CLOSED);
            for (const scope of [C1, C2]) {
              for (const nested of ["transaction", "readTransaction"]) {
                let ran = false;
                await assert.rejects(
                  session[nested](scope, async () => {
                    ran = true;
                  }),
                  CLOSED,
                );
                assert.equal(ran, false);
              }
            }
          })();
          if (outcome === "rollback") throw new Error("boom");
        });
        if (outcome === "rollback") await assert.rejects(first, { message: "boom" });
        else await first;

        await session.transaction(C2, async () => {
          gate.resolve();
          await survivor;
          const { rows } = await session.query(CONTEXT_SQL);
          assert.equal(rows[0].company, "c2");
        });
      }, ONE_CLIENT);
    });
  }
}

for (const [outer, inner] of [
  ["transaction", "readTransaction"],
  ["readTransaction", "transaction"],
]) {
  test(`session: ${inner} nested in ${outer} is rejected and the outer one stays usable`, async () => {
    await withDatabase(async ({ app }) => {
      const { session } = createPostgresEnvironment(app);
      await session[outer](C1, async () => {
        let ran = false;
        await assert.rejects(
          session[inner](C1, async () => {
            ran = true;
          }),
          MODE_CONFLICT,
        );
        assert.equal(ran, false);
        const { rows } = await session.query(CONTEXT_SQL);
        assert.equal(rows[0].company, "c1");
      });
    }, ONE_CLIENT);
  });
}

for (const method of ["transaction", "readTransaction"]) {
  test(`session: nested ${method} joins the outer one`, async () => {
    await withDatabase(async ({ app }) => {
      const { session } = createPostgresEnvironment(app);
      await session[method](C1, async () => {
        const outer = await session.query(CONTEXT_SQL);
        const inner = await session[method](C1, () => session.query(CONTEXT_SQL));
        assert.deepEqual(inner.rows, outer.rows);
        assert.equal(session.inTransaction, true);
      });
    }, ONE_CLIENT);
  });
}
