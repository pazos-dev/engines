import test from "node:test";
import assert from "node:assert/strict";

import { AccountError, SettlementApplicationError } from "@pazos-dev/treasury-core";

import { withDatabase } from "./support/database.mjs";
import {
  accountDto,
  createPostgresEnvironment,
  moneyDto,
  movementDto,
  USD,
  UYU,
} from "./support/environment.mjs";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForLock(admin, pid) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const stats = await admin.query("select wait_event_type from pg_stat_activity where pid = $1", [
      pid,
    ]);
    if (stats.rows[0]?.wait_event_type === "Lock") {
      return true;
    }
    await delay(10);
  }
  return false;
}

test("accounts: commands reject movements on closed, mismatched-currency and missing accounts", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const opened = await environment.commands.registerAccount(
      accountDto({ kind: "bank", idempotencyKey: "account-validation" }),
    );
    const payment = await environment.commands.registerPayment(
      movementDto({
        accountId: opened.account.id,
        amount: moneyDto("100.00", USD),
        idempotencyKey: "payment-account-ok",
      }),
    );
    const receipt = await environment.commands.registerReceipt(
      movementDto({
        accountId: opened.account.id,
        amount: moneyDto("100.00", USD),
        idempotencyKey: "receipt-account-ok",
      }),
    );
    assert.equal(payment.status, "created");
    assert.equal(receipt.status, "created");

    await assert.rejects(
      environment.commands.registerPayment(
        movementDto({
          accountId: opened.account.id,
          amount: moneyDto("100.00", UYU),
          idempotencyKey: "payment-account-currency",
        }),
      ),
      (error) => {
        assert.ok(error instanceof AccountError);
        assert.equal(error.name, "AccountCurrencyMismatchError");
        return true;
      },
    );
    await assert.rejects(
      environment.commands.registerReceipt(
        movementDto({
          accountId: opened.account.id,
          amount: moneyDto("100.00", UYU),
          idempotencyKey: "receipt-account-currency",
        }),
      ),
      (error) => {
        assert.ok(error instanceof AccountError);
        assert.equal(error.name, "AccountCurrencyMismatchError");
        return true;
      },
    );
    await assert.rejects(
      environment.commands.registerPayment(
        movementDto({ accountId: "missing-account", idempotencyKey: "payment-missing-account" }),
      ),
      (error) => {
        assert.ok(error instanceof SettlementApplicationError);
        assert.equal(error.name, "SettlementTargetNotFoundError");
        return true;
      },
    );
    await assert.rejects(
      environment.commands.registerReceipt(
        movementDto({ accountId: "missing-account", idempotencyKey: "receipt-missing-account" }),
      ),
      (error) => {
        assert.ok(error instanceof SettlementApplicationError);
        assert.equal(error.name, "SettlementTargetNotFoundError");
        return true;
      },
    );

    await environment.commands.closeAccount({
      accountId: opened.account.id,
      idempotencyKey: "close-validation-account",
    });
    for (const [command, key] of [
      [environment.commands.registerPayment, "payment-closed-account"],
      [environment.commands.registerReceipt, "receipt-closed-account"],
    ]) {
      await assert.rejects(
        command(
          movementDto({
            accountId: opened.account.id,
            amount: moneyDto("100.00", USD),
            idempotencyKey: key,
          }),
        ),
        (error) => {
          assert.ok(error instanceof AccountError);
          assert.equal(error.name, "AccountClosedError");
          return true;
        },
      );
    }

    const counts = await admin.query(
      `select (select count(*)::int from treasury.accounts) as accounts,
              (select count(*)::int from treasury.payments) as payments,
              (select count(*)::int from treasury.receipts) as receipts,
              (select count(*)::int from treasury.outbox_message) as outbox`,
    );
    assert.deepEqual(counts.rows[0], { accounts: 1, payments: 1, receipts: 1, outbox: 4 });
  });
});

test("accounts: database trigger rejects direct movement inserts by account state and currency", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const usd = await environment.commands.registerAccount(
      accountDto({ kind: "bank", idempotencyKey: "trigger-account-usd" }),
    );
    const eur = await environment.commands.registerAccount(
      accountDto({
        kind: "cash",
        currency: { code: "EUR", scale: 2 },
        idempotencyKey: "trigger-account-eur",
      }),
    );
    await environment.commands.closeAccount({
      accountId: usd.account.id,
      idempotencyKey: "trigger-close-usd",
    });

    const directInsert = (table, id, accountId, currencyCode) =>
      environment.unitOfWork.run(environment.scope, () =>
        environment.db.session.query(
          `insert into treasury.${table}
             (company_id, id, party_id, account_id, method, date, amount_minor, currency_code,
              currency_scale, external_reference, state, idempotency_key)
           values ('company-a', $1, 'party-1', $2, 'transfer', '2026-01-15'::date, 10000, $3, 2,
                   null, 'active', $1)`,
          [id, accountId, currencyCode],
        ),
      );

    for (const table of ["payments", "receipts"]) {
      await assert.rejects(
        directInsert(table, `closed-${table}`, usd.account.id, "USD"),
        (error) => {
          assert.equal(error.code, "23514");
          assert.match(error.message, /account is closed/);
          return true;
        },
      );
      await assert.rejects(
        directInsert(table, `mismatch-${table}`, eur.account.id, "UYU"),
        (error) => {
          assert.equal(error.code, "23514");
          assert.match(error.message, /does not match movement currency/);
          return true;
        },
      );
      await assert.rejects(
        directInsert(table, `missing-${table}`, "missing-account", "USD"),
        (error) => {
          assert.equal(error.code, "23514");
          assert.match(error.message, /missing account/);
          return true;
        },
      );
    }

    const counts = await admin.query(
      `select (select count(*)::int from treasury.payments) as payments,
              (select count(*)::int from treasury.receipts) as receipts`,
    );
    assert.deepEqual(counts.rows[0], { payments: 0, receipts: 0 });
  });
});

test("accounts: a concurrent close blocks the movement insert and rejects it after commit", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const opened = await environment.commands.registerAccount(
      accountDto({ kind: "bank", idempotencyKey: "concurrent-account" }),
    );

    for (const table of ["payments", "receipts"]) {
      const closer = await app.connect();
      const mover = await app.connect();
      try {
        await closer.query("begin");
        await closer.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        await closer.query(
          `update treasury.accounts
              set state = 'closed', updated_at = clock_timestamp()
            where company_id = 'company-a' and id = $1`,
          [opened.account.id],
        );

        await mover.query("begin");
        await mover.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        const pidResult = await mover.query("select pg_backend_pid() as pid");
        const pid = pidResult.rows[0].pid;
        const id = `concurrent-${table}`;
        const inserting = mover.query(
          `insert into treasury.${table}
             (company_id, id, party_id, account_id, method, date, amount_minor, currency_code,
              currency_scale, external_reference, state, idempotency_key)
           values ('company-a', $1, 'party-1', $2, 'transfer', '2026-01-15'::date, 10000, 'USD',
                   2, null, 'active', $1)`,
          [id, opened.account.id],
        );

        // La rechazo puede ocurrir en cuanto el cierre hace commit: se engancha antes de esperar.
        const rejection = assert.rejects(inserting, (error) => {
          assert.equal(error.code, "23514");
          assert.match(error.message, /account is closed/);
          return true;
        });
        assert.equal(await waitForLock(admin, pid), true, `${table} insert waits on the account`);
        await closer.query("commit");
        await rejection;
        await mover.query("rollback").catch(() => undefined);

        const stored = await admin.query(
          `select count(*)::int as count from treasury.${table} where id = $1`,
          [id],
        );
        assert.equal(stored.rows[0].count, 0);
      } finally {
        await closer.query("rollback").catch(() => undefined);
        await mover.query("rollback").catch(() => undefined);
        closer.release();
        mover.release();
      }
    }
  });
});
