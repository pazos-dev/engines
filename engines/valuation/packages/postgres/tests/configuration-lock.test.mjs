import test from "node:test";
import assert from "node:assert/strict";
import { CompanyScope } from "@pazos-dev/valuation-core";

import { PgValuationDb } from "../dist/index.js";
import { CONFIGURATION_LOCK_NAMESPACE } from "../dist/pg-transaction.js";
import { withDatabase } from "./support/database.mjs";
import {
  ARS,
  USD,
  createPgEnvironment,
  deterministicClock,
  deterministicIds,
  entryDto,
  money,
} from "./support/environment.mjs";

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function withTimeout(promise, milliseconds, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), milliseconds);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function waitForAdvisoryWaiter(admin, timeoutMilliseconds = 5000) {
  const deadline = Date.now() + timeoutMilliseconds;
  while (Date.now() < deadline) {
    const result = await admin.query(
      `select count(*)::int as count
         from pg_locks
        where locktype = 'advisory' and not granted
          and database = (
            select oid from pg_database where datname = current_database()
          )`,
    );
    if (result.rows[0].count > 0) return;
    await delay(10);
  }
  throw new Error("timed out waiting for a configuration lock waiter");
}

async function holdSharedConfigurationLock(admin, companyId) {
  const client = await admin.connect();
  await client.query("begin");
  await client.query("select pg_advisory_xact_lock_shared(hashtext($1), hashtext($2))", [
    CONFIGURATION_LOCK_NAMESPACE,
    companyId,
  ]);
  let released = false;
  return {
    async release() {
      if (released) return;
      released = true;
      await client.query("commit");
      client.release();
    },
    async abort() {
      if (released) return;
      released = true;
      await client.query("rollback").catch(() => {});
      client.release();
    },
  };
}

function createEnvironment(app, prefix = "id") {
  const db = PgValuationDb.fromPool(app, {
    clock: deterministicClock(),
    idGenerator: deterministicIds(prefix),
  });
  return { db, environment: createPgEnvironment(db, { companyId: "company-a" }) };
}

test("configuration lock: shared acquisition is reentrant and upgrade in one transaction does not deadlock", async () => {
  await withDatabase(async (_admin, app) => {
    const db = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: deterministicIds("config-reentrant"),
    });
    try {
      const scope = new CompanyScope("company-a");
      await withTimeout(
        db.unitOfWork.run(scope, async (tx) => {
          await tx.configurationLock.acquireShared();
          await tx.configurationLock.acquireShared();
          await tx.configurationLock.acquireExclusive();
          await tx.configurationLock.acquireExclusive();
          await tx.configurationLock.acquireShared();
        }),
        5000,
        "configuration lock reentrant or upgrade path deadlocked",
      );
    } finally {
      await db.close();
    }
  });
});

test("configuration lock: exclusive config writes wait for shared holders and then proceed", async () => {
  await withDatabase(async (admin, app) => {
    const { db, environment } = createEnvironment(app);
    try {
      const currencyBlocker = await holdSharedConfigurationLock(admin, "company-a");
      try {
        const pendingCurrency = environment.commands.setCurrency(USD);
        await waitForAdvisoryWaiter(admin);
        const currencySettled = pendingCurrency.then(
          () => true,
          () => true,
        );
        const settledEarly = await Promise.race([currencySettled, delay(50).then(() => false)]);
        assert.equal(settledEarly, false, "setFunctionalCurrency must wait for shared holders");
        await currencyBlocker.release();
        const currency = await withTimeout(
          pendingCurrency,
          5000,
          "setFunctionalCurrency did not finish after releasing the shared lock",
        );
        assert.deepEqual(currency, USD);
      } finally {
        await currencyBlocker.abort();
      }

      const methodBlocker = await holdSharedConfigurationLock(admin, "company-a");
      try {
        const pendingMethod = environment.commands.setConfig({ method: "fifo" });
        await waitForAdvisoryWaiter(admin);
        const methodSettled = pendingMethod.then(
          () => true,
          () => true,
        );
        const settledEarly = await Promise.race([methodSettled, delay(50).then(() => false)]);
        assert.equal(settledEarly, false, "setMethodConfig must wait for shared holders");
        await methodBlocker.release();
        const config = await withTimeout(
          pendingMethod,
          5000,
          "setMethodConfig did not finish after releasing the shared lock",
        );
        assert.equal(config.method, "fifo");
      } finally {
        await methodBlocker.abort();
      }

      const entryBlocker = await holdSharedConfigurationLock(admin, "company-a");
      try {
        const entry = await withTimeout(
          environment.commands.recordEntry(
            entryDto({
              source: { kind: "purchase", referenceId: "purchase-shared-lock" },
              quantity: "10",
              documentMoney: money("1000.00"),
              occurredAt: "2026-01-01T10:00:00.000Z",
            }),
          ),
          5000,
          "recordEntry should share the configuration lock without waiting on another shared holder",
        );
        assert.equal(entry.status, "created");
        await entryBlocker.release();
      } finally {
        await entryBlocker.abort();
      }
    } finally {
      await db.close();
    }
  });
});

test("configuration lock: concurrent entry and functional currency change keep state and settings aligned", async () => {
  await withDatabase(async (_admin, app) => {
    const db = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: deterministicIds("currency-race"),
    });
    try {
      for (let index = 0; index < 6; index += 1) {
        const companyId = `company-currency-${index}`;
        const environment = createPgEnvironment(db, { companyId });
        await environment.commands.setCurrency(USD);

        const results = await Promise.allSettled([
          environment.commands.recordEntry(
            entryDto({
              source: { kind: "purchase", referenceId: `purchase-currency-${index}` },
              quantity: "10",
              documentMoney: money("1000.00", USD),
              occurredAt: "2026-01-01T10:00:00.000Z",
            }),
          ),
          environment.commands.setCurrency(ARS),
        ]);
        for (const result of results) {
          if (result.status === "rejected") {
            assert.ok(
              ["FunctionalCurrencyConflictError", "MissingCostEntryExchangeRateError"].includes(
                result.reason.name,
              ),
              `unexpected rejection ${result.reason.name}`,
            );
          }
        }

        const settings = await environment.unitOfWork.run(environment.scope, (tx) =>
          tx.settings.findFunctionalCurrency(),
        );
        assert.notEqual(settings, null);
        const unit = await environment.queries.unitCost({
          articleId: "article-1",
          warehouseId: "warehouse-1",
        });
        if (results[0].status === "fulfilled") {
          assert.notEqual(unit, null, "a successful entry must leave its cost state persisted");
        }
        if (unit !== null) {
          assert.equal(unit.value.currency.code, settings.code);
          assert.equal(unit.value.currency.scale, settings.scale);
        }
      }
    } finally {
      await db.close();
    }
  });
});

test("configuration lock: concurrent entry and method change keep stocked state aligned with effective config", async () => {
  await withDatabase(async (_admin, app) => {
    const db = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: deterministicIds("method-race"),
    });
    try {
      for (let index = 0; index < 6; index += 1) {
        const companyId = `company-method-${index}`;
        const environment = createPgEnvironment(db, { companyId });
        await environment.commands.setCurrency(USD);
        await environment.commands.setConfig({ method: "weighted-average" });

        const results = await Promise.allSettled([
          environment.commands.recordEntry(
            entryDto({
              source: { kind: "purchase", referenceId: `purchase-method-${index}` },
              quantity: "10",
              documentMoney: money("1000.00", USD),
              occurredAt: "2026-01-01T10:00:00.000Z",
            }),
          ),
          environment.commands.setConfig({ method: "fifo" }),
        ]);
        assert.equal(results[0].status, "fulfilled", "recordEntry should complete");
        if (results[1].status === "rejected") {
          assert.equal(results[1].reason.name, "CostMethodConflictError");
        }

        const configs = await environment.unitOfWork.run(environment.scope, (tx) =>
          tx.methodConfigs.list(),
        );
        const effectiveMethod = configs.find((config) => config.warehouseId === undefined)?.method;
        assert.notEqual(effectiveMethod, undefined);
        const unit = await environment.queries.unitCost({
          articleId: "article-1",
          warehouseId: "warehouse-1",
        });
        assert.notEqual(unit, null);
        assert.equal(unit.method, effectiveMethod);
        assert.equal(unit.quantity, "10");
      }
    } finally {
      await db.close();
    }
  });
});
