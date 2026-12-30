import test from "node:test";
import assert from "node:assert/strict";

import { CompanyScope } from "@pazos-dev/treasury-core";

import { PgSession, TreasuryDb } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";
import {
  allocationDto,
  createPostgresEnvironment,
  moneyDto,
  movementDto,
  obligationDto,
  UYU,
} from "./support/environment.mjs";

async function settled(promises) {
  const results = await Promise.allSettled(promises);
  return {
    fulfilled: results.filter((result) => result.status === "fulfilled"),
    rejected: results.filter((result) => result.status === "rejected"),
  };
}

test("concurrency: two allocations against the same payment let only one win", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const payment = await environment.commands.registerPayment(
      movementDto({
        amount: moneyDto("100.00", UYU),
        idempotencyKey: "concurrent-payment",
      }),
    );
    const obligation = obligationDto({
      id: "concurrent-obligation",
      obligationAmount: moneyDto("100.00", UYU),
    });

    const results = await settled([
      environment.commands.recordAllocation(
        allocationDto({
          paymentId: payment.payment.id,
          amount: moneyDto("70.00", UYU),
          obligation,
          idempotencyKey: "concurrent-alloc-1",
        }),
      ),
      environment.commands.recordAllocation(
        allocationDto({
          paymentId: payment.payment.id,
          amount: moneyDto("70.00", UYU),
          obligation,
          idempotencyKey: "concurrent-alloc-2",
        }),
      ),
    ]);

    assert.equal(results.fulfilled.length, 1);
    assert.equal(results.rejected.length, 1);
    assert.equal(results.rejected[0].reason?.name, "AllocationExceedsPaymentAvailabilityError");

    const rows = await admin.query(
      `select count(*)::int as count, coalesce(sum(amount_minor), 0)::text as total
         from treasury.allocations where company_id = 'company-a'`,
    );
    assert.deepEqual(rows.rows[0], { count: 1, total: "7000" });

    const keys = await admin.query(
      "select count(*)::int as count from treasury.idempotency_keys where operation = 'record-allocation'",
    );
    assert.equal(keys.rows[0].count, 1);
    const outbox = await admin.query("select count(*)::int as count from treasury.outbox_message");
    assert.equal(outbox.rows[0].count, 2);
  });
});

test("concurrency: two allocations against the same obligation let only one win", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const paymentA = await environment.commands.registerPayment(
      movementDto({ amount: moneyDto("100.00", UYU), idempotencyKey: "obligation-payment-a" }),
    );
    const paymentB = await environment.commands.registerPayment(
      movementDto({ amount: moneyDto("100.00", UYU), idempotencyKey: "obligation-payment-b" }),
    );
    const obligation = obligationDto({
      id: "shared-obligation",
      obligationAmount: moneyDto("100.00", UYU),
    });

    const results = await settled([
      environment.commands.recordAllocation(
        allocationDto({
          paymentId: paymentA.payment.id,
          amount: moneyDto("70.00", UYU),
          obligation,
          idempotencyKey: "obligation-alloc-a",
        }),
      ),
      environment.commands.recordAllocation(
        allocationDto({
          paymentId: paymentB.payment.id,
          amount: moneyDto("70.00", UYU),
          obligation,
          idempotencyKey: "obligation-alloc-b",
        }),
      ),
    ]);

    assert.equal(results.fulfilled.length, 1);
    assert.equal(results.rejected.length, 1);
    assert.equal(results.rejected[0].reason?.name, "AllocationExceedsObligationBalanceError");

    const total = await admin.query(
      `select coalesce(sum(applied_amount_minor), 0)::text as total
         from treasury.allocations
        where company_id = 'company-a' and obligation_id = 'shared-obligation'`,
    );
    assert.equal(total.rows[0].total, "7000");
  });
});

test("concurrency: database trigger blocks direct concurrent over-allocation", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const payment = await environment.commands.registerPayment(
      movementDto({ amount: moneyDto("100.00", UYU), idempotencyKey: "trigger-payment" }),
    );
    const scope = CompanyScope.from({ companyId: "company-a" });

    const insertDirect = (id) => {
      const db = TreasuryDb.fromSession(new PgSession(app));
      return db.session.transaction(scope, async () => {
        await db.session.query(
          `insert into treasury.allocations
             (company_id, id, idempotency_key, source_kind, payment_id, receipt_id, date,
              amount_minor, amount_currency_code, amount_currency_scale, applied_amount_minor,
              applied_currency_code, applied_currency_scale, obligation_id, obligation_party_id,
              obligation_direction, obligation_amount_minor, obligation_currency_code,
              obligation_currency_scale)
           values ('company-a', $1, $1, 'payment', $2, null, '2026-01-16'::date,
                   7000, 'UYU', 2, 7000, 'UYU', 2, 'trigger-obligation', 'party-1', 'payable',
                   10000, 'UYU', 2)`,
          [id, payment.payment.id],
        );
      });
    };

    const results = await settled([insertDirect("direct-alloc-1"), insertDirect("direct-alloc-2")]);
    assert.equal(results.fulfilled.length, 1);
    assert.equal(results.rejected.length, 1);
    assert.equal(results.rejected[0].reason?.code, "23514");

    const total = await admin.query(
      `select count(*)::int as count, coalesce(sum(amount_minor), 0)::text as total
         from treasury.allocations where company_id = 'company-a'`,
    );
    assert.deepEqual(total.rows[0], { count: 1, total: "7000" });
  });
});

test("concurrency: identical idempotency keys execute the effect once and replay to both", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const dto = movementDto({
      amount: moneyDto("55.00", UYU),
      idempotencyKey: "concurrent-key",
    });

    const results = await settled([
      environment.commands.registerPayment(dto),
      environment.commands.registerPayment(dto),
    ]);
    assert.equal(results.fulfilled.length, 2);
    const first = results.fulfilled[0].value;
    const second = results.fulfilled[1].value;
    assert.deepEqual([first.status, second.status].toSorted(), ["alreadyRecorded", "created"]);
    assert.equal(first.payment.id, second.payment.id);

    const counts = await admin.query(
      `select (select count(*)::int from treasury.payments) as payments,
              (select count(*)::int from treasury.outbox_message) as outbox,
              (select count(*)::int from treasury.idempotency_keys) as keys`,
    );
    assert.deepEqual(counts.rows[0], { payments: 1, outbox: 1, keys: 1 });
  });
});

test("concurrency: concurrent reconciliation of one target rejects the duplicate", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const payment = await environment.commands.registerPayment(
      movementDto({ amount: moneyDto("30.00", UYU), idempotencyKey: "reconcile-payment" }),
    );
    const base = {
      targetKind: "payment",
      targetId: payment.payment.id,
      date: "2026-01-20",
      statementReference: "statement-concurrent",
    };

    const results = await settled([
      environment.commands.reconcileMovement({ ...base, idempotencyKey: "reconcile-a" }),
      environment.commands.reconcileMovement({ ...base, idempotencyKey: "reconcile-b" }),
    ]);
    assert.equal(results.fulfilled.length, 1);
    assert.equal(results.rejected.length, 1);
    assert.equal(results.rejected[0].reason?.name, "ReconciliationAlreadyReconciledError");

    const count = await admin.query("select count(*)::int as count from treasury.reconciliations");
    assert.equal(count.rows[0].count, 1);
  });
});

test("database rejects allocations whose source does not match the obligation direction", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const payment = await environment.commands.registerPayment(
      movementDto({ amount: moneyDto("100.00", UYU), idempotencyKey: "direction-payment" }),
    );
    const receipt = await environment.commands.registerReceipt(
      movementDto({ amount: moneyDto("100.00", UYU), idempotencyKey: "direction-receipt" }),
    );
    const insertDirect = (id, sourceKind, sourceId, direction) =>
      environment.unitOfWork.run(environment.scope, () =>
        environment.db.session.query(
          `insert into treasury.allocations
             (company_id, id, idempotency_key, source_kind, payment_id, receipt_id, date,
              amount_minor, amount_currency_code, amount_currency_scale, applied_amount_minor,
              applied_currency_code, applied_currency_scale, obligation_id, obligation_party_id,
              obligation_direction, obligation_amount_minor, obligation_currency_code,
              obligation_currency_scale)
           values ('company-a', $1, $1, $2, $3, $4, '2026-01-16'::date,
                   1000, 'UYU', 2, 1000, 'UYU', 2, 'direction-obligation', 'party-1', $5,
                   10000, 'UYU', 2)`,
          [
            id,
            sourceKind,
            sourceKind === "payment" ? sourceId : null,
            sourceKind === "receipt" ? sourceId : null,
            direction,
          ],
        ),
      );

    await assert.rejects(
      insertDirect("bad-payment-direction", "payment", payment.payment.id, "receivable"),
      (error) => error.code === "23514",
    );
    await assert.rejects(
      insertDirect("bad-receipt-direction", "receipt", receipt.receipt.id, "payable"),
      (error) => error.code === "23514",
    );
    const rows = await admin.query(
      "select count(*)::int as count from treasury.allocations where id in ('bad-payment-direction','bad-receipt-direction')",
    );
    assert.equal(rows.rows[0].count, 0);
  });
});

test("database trigger enforces the obligation cap across distinct payment sources", async () => {
  await withDatabase(async ({ admin, app }) => {
    const env = createPostgresEnvironment(app, { companyId: "company-a" });
    const amount = moneyDto("100.00", UYU);
    const first = await env.commands.registerPayment(
      movementDto({ amount, idempotencyKey: "direct-cap-payment-a" }),
    );
    const second = await env.commands.registerPayment(
      movementDto({ amount, idempotencyKey: "direct-cap-payment-b" }),
    );
    const insert = (id, paymentId, minor) =>
      admin.query(
        `insert into treasury.allocations
           (company_id, id, idempotency_key, source_kind, payment_id, receipt_id, date,
            amount_minor, amount_currency_code, amount_currency_scale, applied_amount_minor,
            applied_currency_code, applied_currency_scale, obligation_id, obligation_party_id,
            obligation_direction, obligation_amount_minor, obligation_currency_code,
            obligation_currency_scale)
         values ('company-a', $1, $2, 'payment', $3, null, '2026-01-16'::date,
                 $4, 'UYU', 2, $4, 'UYU', 2, 'direct-cap-obligation', 'party-1',
                 'payable', 10000, 'UYU', 2)`,
        [id, `key-${id}`, paymentId, minor],
      );
    const rows = () =>
      admin.query(
        `select id, payment_id, applied_amount_minor::text as applied
           from treasury.allocations
          where obligation_id = 'direct-cap-obligation' order by id`,
      );

    await insert("direct-cap-60", first.payment.id, 6000);
    const before = await rows();
    await assert.rejects(insert("direct-cap-41", second.payment.id, 4100), (error) => {
      assert.equal(error.code, "23514");
      assert.equal(error.message, "treasury allocation exceeds obligation balance");
      return true;
    });
    assert.deepEqual((await rows()).rows, before.rows);

    await insert("direct-cap-40", second.payment.id, 4000);
    assert.deepEqual(
      (await rows()).rows.map((row) => row.applied),
      ["6000", "4000"],
    );
  });
});
