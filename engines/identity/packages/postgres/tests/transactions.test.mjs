import assert from "node:assert/strict";

import { Company } from "@pazos-dev/identity-core";
import { Pool } from "pg";

import {
  DatabaseConfigurationError,
  LockTimeoutError,
  PgCompanyRepository,
  PgCompanyUnitOfWork,
  PgDatabase,
  PgUserUnitOfWork,
  StatementTimeoutError,
  TransientDatabaseError,
} from "../dist/index.js";
import { connectionStringFor, integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  companyIdOf,
  deferred,
  pause,
  seedCompany,
  seedMembership,
  seedUser,
  slugOf,
  userIdOf,
  uuid,
} from "./helpers/identity.mjs";

function companyRow(id, name, slug) {
  return new Company({ id: companyIdOf(id), name, slug: slugOf(slug) });
}

async function companyCount(pool) {
  const { rows } = await pool.query("select count(*)::int as total from company");

  return rows[0].total;
}

integrationTest("a nested transaction joins the outer one and commits only with it", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const database = new PgDatabase(pool);
    const companies = new PgCompanyRepository(database);
    const first = uuid();
    const second = uuid();

    await database.transaction(async () => {
      await companies.insert(companyRow(first, "First", "first-co"));

      const joined = await database.transaction(async () => {
        await companies.insert(companyRow(second, "Second", "second-co"));
        return "joined";
      });

      assert.equal(joined, "joined");
      assert.equal(
        await companyCount(pool),
        0,
        "the inner transaction did not commit independently of the outer one",
      );
    });

    assert.ok(await companies.findById(companyIdOf(first)));
    assert.ok(await companies.findById(companyIdOf(second)));
  });
});

integrationTest("a nested transaction error rolls back the outer work", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const database = new PgDatabase(pool);
    const companies = new PgCompanyRepository(database);
    const first = uuid();
    const second = uuid();

    await assert.rejects(
      () =>
        database.transaction(async () => {
          await companies.insert(companyRow(first, "First", "first-co"));

          await database.transaction(async () => {
            await companies.insert(companyRow(second, "Second", "second-co"));
            throw new Error("inner failure");
          });
        }),
      /inner failure/,
    );

    assert.equal(await companyCount(pool), 0, "the outer rollback undoes both writes");
  });
});

integrationTest(
  "a nested transaction has no savepoint: a caught inner error leaves its writes",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const companies = new PgCompanyRepository(database);
      const first = uuid();
      const second = uuid();
      const third = uuid();

      await database.transaction(async () => {
        await companies.insert(companyRow(first, "First", "first-co"));

        try {
          await database.transaction(async () => {
            await companies.insert(companyRow(second, "Second", "second-co"));
            throw new Error("caught by the outer work");
          });
        } catch {
          // La politica es unirse sin savepoint: el error atrapado no deshace lo ya escrito.
        }

        await companies.insert(companyRow(third, "Third", "third-co"));
      });

      assert.equal(
        await companyCount(pool),
        3,
        "joining without a savepoint means only the outer rollback undoes nested writes",
      );
    });
  },
);

integrationTest("connections return to the pool after commit, rollback and throw", async () => {
  await withAdapterDatabase(async ({ name }) => {
    const pool = new Pool({ connectionString: connectionStringFor(name), max: 1 });

    try {
      const database = new PgDatabase(pool);

      await database.transaction(async () => database.query("select 1 as value"));
      assert.equal(pool.idleCount, 1);
      assert.equal(pool.totalCount, 1);

      await assert.rejects(() =>
        database.transaction(async () => {
          await database.query("select 1 as value");
          throw new Error("rollback me");
        }),
      );
      assert.equal(pool.idleCount, 1);
      assert.equal(pool.totalCount, 1);

      const { rows } = await database.query("select 2 as value");
      assert.equal(rows[0].value, 2);
      assert.equal(pool.idleCount, 1);
      assert.equal(pool.totalCount, 1);
    } finally {
      await pool.end();
    }
  });
});

integrationTest(
  "statement_timeout rejects with the classified named error and releases the connection",
  async () => {
    await withAdapterDatabase(async ({ name }) => {
      const pool = new Pool({ connectionString: connectionStringFor(name), max: 1 });

      try {
        const database = new PgDatabase(pool, { statementTimeoutMs: 50 });

        await assert.rejects(
          () => database.transaction(async () => database.query("select pg_sleep(0.2)")),
          (error) => {
            assert.ok(error instanceof StatementTimeoutError);
            assert.equal(error.name, "StatementTimeoutError");
            assert.equal(error.code, "STATEMENT_TIMEOUT");
            assert.equal(error.sqlState, "57014");
            return true;
          },
        );
        assert.equal(pool.idleCount, 1, "the timed out transaction released its connection");
        assert.equal(pool.totalCount, 1);

        await assert.rejects(
          () => database.query("select pg_sleep(0.2)"),
          (error) => {
            assert.ok(error instanceof StatementTimeoutError);
            assert.equal(error.code, "STATEMENT_TIMEOUT");
            return true;
          },
        );
        assert.equal(pool.idleCount, 1);

        const { rows } = await database.query("select 3 as value");
        assert.equal(rows[0].value, 3);
      } finally {
        await pool.end();
      }
    });
  },
);

integrationTest("lock_timeout rejects with the classified named error and releases", async () => {
  await withAdapterDatabase(async ({ pool, name }) => {
    const company = await seedCompany(pool);
    const timeoutPool = new Pool({ connectionString: connectionStringFor(name), max: 2 });

    try {
      const database = new PgDatabase(timeoutPool, { lockTimeoutMs: 50 });
      const entered = deferred();
      const release = deferred();

      const holder = database.transaction(async () => {
        await database.query("select id from company where id = $1 for update", [company.id]);
        entered.resolve();
        await release.promise;
      });

      await entered.promise;

      try {
        await assert.rejects(
          () =>
            database.transaction(() =>
              database.query("select id from company where id = $1 for update", [company.id]),
            ),
          (error) => {
            assert.ok(error instanceof LockTimeoutError);
            assert.equal(error.name, "LockTimeoutError");
            assert.equal(error.code, "LOCK_TIMEOUT");
            assert.equal(error.sqlState, "55P03");
            return true;
          },
        );
      } finally {
        release.resolve();
      }

      await holder;
      assert.equal(timeoutPool.idleCount, 2, "both connections returned to the pool");
      assert.equal(timeoutPool.totalCount, 2);
    } finally {
      await timeoutPool.end();
    }
  });
});

integrationTest(
  "serialization and deadlock SQLSTATE errors are classified while others stay raw",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);

      for (const sqlState of ["40001", "40P01"]) {
        await assert.rejects(
          () =>
            database.query(
              `do $$ begin raise exception 'simulated' using errcode = '${sqlState}'; end $$;`,
            ),
          (error) => {
            assert.ok(error instanceof TransientDatabaseError);
            assert.equal(error.name, "TransientDatabaseError");
            assert.equal(error.code, "TRANSIENT_DATABASE_ERROR");
            assert.equal(error.sqlState, sqlState);
            return true;
          },
        );
      }

      await assert.rejects(
        () => database.query("select 1 / 0"),
        (error) => {
          assert.equal(error instanceof TransientDatabaseError, false);
          assert.equal(error.code, "22012");
          return true;
        },
        "non-transient errors keep their PostgreSQL code",
      );
    });
  },
);

integrationTest(
  "bounded transient retry reruns only opted transactions and never non-transient failures",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const serializationFailure = (errcode) =>
        database.query(
          `do $$ begin raise exception 'retry me' using errcode = '${errcode}'; end $$;`,
        );

      let attempts = 0;

      await database.transaction(
        async () => {
          attempts += 1;

          if (attempts === 1) {
            await serializationFailure("40001");
          }

          const { rows } = await database.query("select 42 as value");
          assert.equal(rows[0].value, 42);
        },
        { retryTransient: { maxAttempts: 3, baseDelayMs: 0 } },
      );
      assert.equal(attempts, 2, "a transient failure was retried once and succeeded");

      attempts = 0;
      await assert.rejects(
        () =>
          database.transaction(
            async () => {
              attempts += 1;
              await database.query("select 1 / 0");
            },
            { retryTransient: { maxAttempts: 3, baseDelayMs: 0 } },
          ),
        (error) => error.code === "22012",
      );
      assert.equal(attempts, 1, "a non-transient error is never retried");

      attempts = 0;
      await assert.rejects(
        () =>
          database.transaction(
            async () => {
              attempts += 1;
              await serializationFailure("40P01");
            },
            { retryTransient: { maxAttempts: 2, baseDelayMs: 0 } },
          ),
        (error) => error instanceof TransientDatabaseError,
      );
      assert.equal(attempts, 2, "the retry is bounded by maxAttempts");

      attempts = 0;
      await assert.rejects(
        () =>
          database.transaction(async () => {
            attempts += 1;
            await serializationFailure("40001");
          }),
        (error) => error instanceof TransientDatabaseError,
      );
      assert.equal(attempts, 1, "transient retry is opt-in and off by default");

      await assert.rejects(
        () =>
          database.transaction(async () => undefined, {
            retryTransient: { maxAttempts: 0, baseDelayMs: 0 },
          }),
        (error) => error instanceof DatabaseConfigurationError,
      );
      assert.throws(
        () => new PgDatabase(pool, { statementTimeoutMs: 0 }),
        (error) => error instanceof DatabaseConfigurationError,
      );
      assert.throws(
        () => new PgDatabase(pool, { lockTimeoutMs: -1 }),
        (error) => error instanceof DatabaseConfigurationError,
      );
    });
  },
);

integrationTest("concurrent flows locking company then user do not deadlock", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const database = new PgDatabase(pool, { lockTimeoutMs: 500 });
    const companyWork = new PgCompanyUnitOfWork(database);
    const userWork = new PgUserUnitOfWork(database);
    const first = await seedCompany(pool);
    const second = await seedCompany(pool, { name: "Other", slug: "other" });
    const user = await seedUser(pool, { companyId: first.id });
    await seedMembership(pool, { companyId: second.id, userId: user.id });
    const userId = userIdOf(user.id);

    const flow = (companyId) =>
      companyWork.runLocked(companyId, () =>
        userWork.runLocked(userId, async () => {
          await database.query(
            "update membership set status = status where company_id = $1 and user_id = $2",
            [companyId.value, userId.value],
          );
          await pause(60);
          return companyId.value;
        }),
      );

    const results = await Promise.all([flow(companyIdOf(first.id)), flow(companyIdOf(second.id))]);

    assert.deepEqual(results, [first.id, second.id]);
  });
});
