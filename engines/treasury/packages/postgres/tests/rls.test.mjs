import test from "node:test";
import assert from "node:assert/strict";

import { CompanyScope } from "@pazos-dev/treasury-core";

import { PgSession, TreasuryDb } from "../dist/index.js";
import { BUSINESS_TABLES, appRole, withDatabase } from "./support/database.mjs";
import {
  accountDto,
  createPostgresEnvironment,
  movementDto,
  moneyDto,
  UYU,
} from "./support/environment.mjs";

function scopeOf(companyId) {
  return CompanyScope.from({ companyId });
}

test("RLS: denies reads and writes without context and rejects cross-company rows", async () => {
  await withDatabase(async ({ app }) => {
    const probe = await app.connect();
    try {
      for (const qualified of BUSINESS_TABLES) {
        const counted = await probe.query(`select count(*)::int as count from ${qualified}`);
        assert.equal(counted.rows[0].count, 0, `${qualified} without context`);
      }
      await assert.rejects(
        probe.query(
          `insert into treasury.accounts
             (company_id, id, kind, currency_code, currency_scale, state)
           values ('company-a', 'account-1', 'cash', 'USD', 2, 'active')`,
        ),
        (error) => error.code === "42501",
      );
    } finally {
      probe.release();
    }

    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    await assert.rejects(
      () =>
        environment.unitOfWork.run(environment.scope, () =>
          environment.db.session.query(
            `insert into treasury.accounts
               (company_id, id, kind, currency_code, currency_scale, state)
             values ('company-b', 'account-1', 'cash', 'USD', 2, 'active')`,
          ),
        ),
      (error) => error.code === "42501",
    );
  });
});

test("RLS: hides other companies, rejects cross-company relations and keeps state unchanged", async () => {
  await withDatabase(async ({ app }) => {
    const a = createPostgresEnvironment(app, { companyId: "company-a" });
    const b = createPostgresEnvironment(app, { companyId: "company-b" });

    const paymentB = await b.commands.registerPayment(
      movementDto({ amount: moneyDto("100.00", UYU), idempotencyKey: "payment-b" }),
    );
    const paymentA = await a.commands.registerPayment(
      movementDto({ amount: moneyDto("100.00", UYU), idempotencyKey: "payment-a" }),
    );

    const movementsA = await a.queries.movements({});
    const movementsB = await b.queries.movements({});
    assert.deepEqual(
      movementsA.items.map((item) => item.id),
      [paymentA.payment.id],
    );
    assert.deepEqual(
      movementsB.items.map((item) => item.id),
      [paymentB.payment.id],
    );

    await assert.rejects(
      () =>
        a.commands.recordAllocation({
          paymentId: paymentB.payment.id,
          date: "2026-01-16",
          amount: moneyDto("10.00", UYU),
          obligation: {
            id: "obligation-a",
            partyId: "party-1",
            direction: "payable",
            obligationAmount: moneyDto("100.00", UYU),
          },
          idempotencyKey: "cross-allocation",
        }),
      (error) => error.name === "SettlementTargetNotFoundError",
    );

    const updateOther = await a.unitOfWork.run(a.scope, () =>
      a.db.session.query("update treasury.payments set state = 'cancelled' where id = $1", [
        paymentB.payment.id,
      ]),
    );
    assert.equal(updateOther.rowCount, 0);
    const checkOther = await a.unitOfWork.run(a.scope, () =>
      a.db.session.query("select count(*)::int as count from treasury.payments where id = $1", [
        paymentB.payment.id,
      ]),
    );
    assert.equal(checkOther.rows[0].count, 0);

    await assert.rejects(
      () =>
        a.unitOfWork.run(a.scope, () =>
          a.db.session.query(
            `insert into treasury.allocations
               (company_id, id, idempotency_key, source_kind, payment_id, receipt_id, date,
                amount_minor, amount_currency_code, amount_currency_scale, applied_amount_minor,
                applied_currency_code, applied_currency_scale, obligation_id, obligation_party_id,
                obligation_direction, obligation_amount_minor, obligation_currency_code,
                obligation_currency_scale)
             values ('company-a', 'cross-alloc', 'cross-alloc-key', 'payment', $1, null,
                     '2026-01-16'::date, 100, 'UYU', 2, 100, 'UYU', 2, 'obligation-a', 'party-1',
                     'payable', 100, 'UYU', 2)`,
            [paymentB.payment.id],
          ),
        ),
      (error) => error.code === "23503",
    );
  });
});

test("RLS: a reused pool connection alternates companies and clears scope on rollback", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const session = new PgSession(app);
      const db = TreasuryDb.fromSession(session);
      const a = scopeOf("company-a");
      const b = scopeOf("company-b");

      await db.unitOfWork.run(a, () =>
        db.session.query(
          `insert into treasury.accounts
             (company_id, id, kind, currency_code, currency_scale, state)
           values ('company-a', 'account-a', 'cash', 'USD', 2, 'active')`,
        ),
      );
      await db.unitOfWork.run(b, () =>
        db.session.query(
          `insert into treasury.accounts
             (company_id, id, kind, currency_code, currency_scale, state)
           values ('company-b', 'account-b', 'bank', 'UYU', 2, 'active')`,
        ),
      );

      const readAccounts = (scope) =>
        db.unitOfWork.run(scope, () =>
          db.session.query("select company_id, id from treasury.accounts order by id"),
        );

      assert.deepEqual((await readAccounts(a)).rows, [
        { company_id: "company-a", id: "account-a" },
      ]);
      assert.deepEqual((await readAccounts(b)).rows, [
        { company_id: "company-b", id: "account-b" },
      ]);
      assert.deepEqual((await readAccounts(a)).rows, [
        { company_id: "company-a", id: "account-a" },
      ]);

      await assert.rejects(
        () =>
          db.unitOfWork.run(a, async () => {
            await db.session.query(
              `insert into treasury.accounts
                 (company_id, id, kind, currency_code, currency_scale, state)
               values ('company-a', 'rolled-back', 'cash', 'USD', 2, 'active')`,
            );
            throw new Error("rollback the company scope");
          }),
        /rollback the company scope/,
      );

      const afterRollback = await db.unitOfWork.run(b, () =>
        db.session.query("select company_id, id from treasury.accounts order by id"),
      );
      assert.deepEqual(afterRollback.rows, [{ company_id: "company-b", id: "account-b" }]);

      const probe = await admin.query(
        "select count(*)::int as count from treasury.accounts where id = 'rolled-back'",
      );
      assert.equal(probe.rows[0].count, 0);

      const client = await app.connect();
      try {
        const setting = await client.query(
          "select current_setting('app.company_id', true) as company",
        );
        assert.ok(
          setting.rows[0].company === null || setting.rows[0].company === "",
          "the pooled connection keeps no company scope after commit or rollback",
        );
      } finally {
        client.release();
      }
    },
    { appOptions: { max: 1 } },
  );
});

test("RLS: nested sessions join the same company and roll back together", async () => {
  await withDatabase(async ({ admin, app }) => {
    const session = new PgSession(app);
    const left = TreasuryDb.fromSession(session, {
      idGenerator: { newId: () => "nested-id" },
    });
    const right = TreasuryDb.fromSession(session);
    const a = scopeOf("company-a");
    const b = scopeOf("company-b");

    await assert.rejects(
      () =>
        left.unitOfWork.run(a, async () => {
          await left.unitOfWork.run(a, () =>
            left.session.query(
              `insert into treasury.accounts
                 (company_id, id, kind, currency_code, currency_scale, state)
               values ('company-a', 'nested-a', 'cash', 'USD', 2, 'active')`,
            ),
          );
          await assert.rejects(
            () => right.unitOfWork.run(b, async () => undefined),
            (error) => error.name === "CompanyScopeMismatchError",
          );
          await right.unitOfWork.run(a, () =>
            right.session.query(
              `insert into treasury.accounts
                 (company_id, id, kind, currency_code, currency_scale, state)
               values ('company-a', 'nested-b', 'cash', 'USD', 2, 'active')`,
            ),
          );
          throw new Error("outer rollback");
        }),
      /outer rollback/,
    );

    const count = await admin.query("select count(*)::int as count from treasury.accounts");
    assert.equal(count.rows[0].count, 0);

    await assert.rejects(
      () =>
        left.unitOfWork.run(a, () =>
          left.session.query(
            `insert into treasury.accounts
               (company_id, id, kind, currency_code, currency_scale, state)
             values ('company-b', 'wrong-company', 'cash', 'USD', 2, 'active')`,
          ),
        ),
      (error) => error.code === "42501",
    );
  });
});

test("RLS: app role is not owner or BYPASSRLS and coordinator sees every company", async () => {
  await withDatabase(async ({ admin, app }) => {
    const a = createPostgresEnvironment(app, { companyId: "company-a" });
    const b = createPostgresEnvironment(app, { companyId: "company-b" });

    await a.commands.registerAccount(accountDto({ idempotencyKey: "account-a" }));
    await b.commands.registerAccount(accountDto({ idempotencyKey: "account-b" }));

    const role = await admin.query(
      "select rolsuper, rolbypassrls from pg_roles where rolname = $1",
      [appRole],
    );
    assert.equal(role.rows[0].rolsuper, false);
    assert.equal(role.rows[0].rolbypassrls, false);

    for (const qualified of BUSINESS_TABLES) {
      const [schema, table] = qualified.split(".");
      const owner = await admin.query(
        "select tableowner from pg_tables where schemaname = $1 and tablename = $2",
        [schema, table],
      );
      assert.notEqual(owner.rows[0].tableowner, appRole, `${qualified} owner`);
    }

    const coordinator = await admin.connect();
    try {
      await coordinator.query("set session authorization erp_outbox_coordinator");
      const { rows } = await coordinator.query(
        `select company_id, count(*)::int as count
           from treasury.outbox_message
          group by company_id order by company_id`,
      );
      assert.deepEqual(rows, [
        { company_id: "company-a", count: 1 },
        { company_id: "company-b", count: 1 },
      ]);
      await coordinator.query("reset session authorization");
    } finally {
      coordinator.release();
    }

    // Trabajo de background: el job arma el ambito desde la fila persistida y solo ve su empresa.
    const pending = await admin.query(
      "select company_id, id from treasury.outbox_message order by company_id",
    );
    for (const row of pending.rows) {
      const session = new PgSession(app);
      const db = TreasuryDb.fromSession(session);
      const seen = await db.unitOfWork.run(scopeOf(row.company_id), () =>
        db.session.query("select company_id, id from treasury.outbox_message order by id"),
      );
      assert.deepEqual(seen.rows, [{ company_id: row.company_id, id: row.id }]);
    }
  });
});
