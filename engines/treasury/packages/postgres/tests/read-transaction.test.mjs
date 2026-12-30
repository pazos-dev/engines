import test from "node:test";
import assert from "node:assert/strict";

import { CompanyScope } from "@pazos-dev/treasury-core";

import { withDatabase } from "./support/database.mjs";
import { accountDto, createPostgresEnvironment, movementDto } from "./support/environment.mjs";

test("runRead: repeatable read keeps a stable snapshot across a concurrent commit", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    await environment.commands.registerPayment(
      movementDto({ idempotencyKey: "snapshot-payment-1" }),
    );

    let readyResolve;
    const ready = new Promise((resolve) => {
      readyResolve = resolve;
    });
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });

    const reading = environment.unitOfWork.runRead(environment.scope, async () => {
      const isolation = await environment.db.session.query("show transaction_isolation");
      const readOnly = await environment.db.session.query("show transaction_read_only");
      const before = await environment.db.session.query(
        "select count(*)::int as count from treasury.payments",
      );
      readyResolve();
      await gate;
      const after = await environment.db.session.query(
        "select count(*)::int as count from treasury.payments",
      );
      return {
        isolation: isolation.rows[0].transaction_isolation,
        readOnly: readOnly.rows[0].transaction_read_only,
        before: before.rows[0].count,
        after: after.rows[0].count,
      };
    });

    await ready;
    await environment.commands.registerPayment(
      movementDto({ idempotencyKey: "snapshot-payment-2" }),
    );
    release();
    const seen = await reading;
    assert.deepEqual(seen, {
      isolation: "repeatable read",
      readOnly: "on",
      before: 1,
      after: 1,
    });

    const fresh = await environment.unitOfWork.runRead(environment.scope, () =>
      environment.db.session.query("select count(*)::int as count from treasury.payments"),
    );
    assert.equal(fresh.rows[0].count, 2);
    const stored = await admin.query("select count(*)::int as count from treasury.payments");
    assert.equal(stored.rows[0].count, 2);
  });
});

test("runRead: writes inside the read-only transaction fail and leave no state", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });

    await assert.rejects(
      environment.unitOfWork.runRead(environment.scope, () =>
        environment.db.session.query(
          `insert into treasury.accounts
             (company_id, id, kind, currency_code, currency_scale, state)
           values ('company-a', 'read-only-direct', 'cash', 'USD', 2, 'active')`,
        ),
      ),
      (error) => {
        assert.equal(error.code, "25006");
        return true;
      },
    );
    await assert.rejects(
      environment.unitOfWork.runRead(environment.scope, () =>
        environment.commands.registerAccount(accountDto({ idempotencyKey: "read-only-command" })),
      ),
      (error) => {
        assert.equal(error.code, "25006");
        return true;
      },
    );

    const counts = await admin.query(
      `select (select count(*)::int from treasury.accounts) as accounts,
              (select count(*)::int from treasury.outbox_message) as outbox,
              (select count(*)::int from treasury.idempotency_keys) as keys`,
    );
    assert.deepEqual(counts.rows[0], { accounts: 0, outbox: 0, keys: 0 });
  });
});

test("runRead: nested reads join the same scope and reject a different company", async () => {
  await withDatabase(async ({ app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const other = CompanyScope.from({ companyId: "company-b" });
    await environment.commands.registerPayment(movementDto({ idempotencyKey: "nested-payment" }));

    const result = await environment.unitOfWork.runRead(environment.scope, async () => {
      const outer = await environment.db.session.query(
        "select count(*)::int as count from treasury.payments",
      );
      const inner = await environment.unitOfWork.runRead(environment.scope, () =>
        environment.db.session.query("select count(*)::int as count from treasury.payments"),
      );
      await assert.rejects(
        () => environment.unitOfWork.runRead(other, async () => undefined),
        (error) => {
          assert.equal(error.name, "CompanyScopeMismatchError");
          return true;
        },
      );
      return { outer: outer.rows[0].count, inner: inner.rows[0].count };
    });
    assert.deepEqual(result, { outer: 1, inner: 1 });

    const direct = await environment.session.readTransaction(environment.scope, () =>
      environment.session.query("select count(*)::int as count from treasury.payments"),
    );
    assert.equal(direct.rows[0].count, 1);

    await assert.rejects(
      environment.session.readTransaction(environment.scope, () =>
        environment.session.readTransaction(other, async () => undefined),
      ),
      (error) => {
        assert.equal(error.name, "CompanyScopeMismatchError");
        return true;
      },
    );
  });
});
