import test from "node:test";
import assert from "node:assert/strict";

import { withDatabase } from "./support/database.mjs";
import {
  allocationDto,
  cancellationDto,
  createPostgresEnvironment,
  moneyDto,
  movementDto,
  obligationDto,
  UYU,
} from "./support/environment.mjs";

test("derived balance view matches core query after allocations and cancellations (DT5)", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const payment = await environment.commands.registerPayment(
      movementDto({ amount: moneyDto("1000.00", UYU), idempotencyKey: "view-payment" }),
    );
    const obligation = obligationDto({
      id: "view-obligation",
      obligationAmount: moneyDto("1000.00", UYU),
    });
    await environment.commands.recordAllocation(
      allocationDto({
        paymentId: payment.payment.id,
        amount: moneyDto("200.00", UYU),
        obligation,
        idempotencyKey: "view-alloc-1",
      }),
    );
    await environment.commands.recordAllocation(
      allocationDto({
        paymentId: payment.payment.id,
        amount: moneyDto("150.00", UYU),
        obligation,
        idempotencyKey: "view-alloc-2",
      }),
    );
    const cancelled = await environment.commands.recordAllocation(
      allocationDto({
        paymentId: payment.payment.id,
        amount: moneyDto("50.00", UYU),
        obligation,
        idempotencyKey: "view-alloc-3",
      }),
    );
    await environment.commands.cancelMovement(
      cancellationDto({
        targetKind: "allocation",
        targetId: cancelled.allocation.id,
        reason: "duplicate allocation",
        idempotencyKey: "view-cancel",
      }),
    );

    const coreBalance = await environment.queries.derivedBalance({
      obligationId: "view-obligation",
      obligationAmount: moneyDto("1000.00", UYU),
    });
    assert.deepEqual(coreBalance.balance, moneyDto("650.00", UYU));

    const view = await environment.unitOfWork.run(environment.scope, () =>
      environment.db.session.query(
        `select obligation_id, direction,
                obligation_amount_minor::text as obligation_amount_minor,
                notes_minor::text as notes_minor, allocated_minor::text as allocated_minor,
                balance_minor::text as balance_minor, currency_code, currency_scale
           from treasury.derived_balances
          where obligation_id = $1`,
        ["view-obligation"],
      ),
    );
    assert.equal(view.rows.length, 1);
    assert.deepEqual(view.rows[0], {
      obligation_id: "view-obligation",
      direction: "payable",
      obligation_amount_minor: "100000",
      notes_minor: "0",
      allocated_minor: "35000",
      balance_minor: "65000",
      currency_code: "UYU",
      currency_scale: 2,
    });

    const functionBalance = await environment.unitOfWork.run(environment.scope, () =>
      environment.db.session.query(
        `select treasury.derived_balance_minor($1, $2, $3::bigint, $4::bigint[])::text as balance`,
        ["company-a", "view-obligation", "100000", ["10000", "5000"]],
      ),
    );
    assert.equal(functionBalance.rows[0].balance, "50000");

    const coreWithNotes = await environment.queries.derivedBalance({
      obligationId: "view-obligation",
      obligationAmount: moneyDto("1000.00", UYU),
      noteAmounts: [moneyDto("100.00", UYU), moneyDto("50.00", UYU)],
    });
    assert.deepEqual(coreWithNotes.balance, moneyDto("500.00", UYU));

    await assert.rejects(
      () =>
        environment.unitOfWork.run(environment.scope, () =>
          environment.db.session.query(
            `select treasury.derived_balance_minor($1, $2, $3::bigint)`,
            ["company-a", "view-obligation", "10000"],
          ),
        ),
      (error) => error.code === "23514",
    );

    // La vista respeta RLS: otra empresa no ve la obligacion.
    const other = createPostgresEnvironment(app, { companyId: "company-b" });
    const otherView = await other.unitOfWork.run(other.scope, () =>
      other.db.session.query(
        "select obligation_id from treasury.derived_balances where obligation_id = $1",
        ["view-obligation"],
      ),
    );
    assert.deepEqual(otherView.rows, []);

    const relation = await admin.query(
      "select to_regclass('treasury.derived_balances') as view_name, to_regclass('treasury.derived_balances') is not null as exists",
    );
    assert.equal(relation.rows[0].exists, true);
  });
});

test("source cancellation frees obligation capacity for a new allocation (DT5, T8.4)", async () => {
  await withDatabase(async ({ admin, app }) => {
    for (const kind of ["payment", "receipt"]) {
      const suffix = kind === "payment" ? "pay" : "rec";
      const environment = createPostgresEnvironment(app, { companyId: `company-${suffix}` });
      const amount = moneyDto("100.00", UYU);
      const obligation = obligationDto({
        id: `obligation-${suffix}`,
        direction: kind === "payment" ? "payable" : "receivable",
        obligationAmount: amount,
      });
      const register =
        kind === "payment"
          ? environment.commands.registerPayment
          : environment.commands.registerReceipt;
      const oldSource = await register(movementDto({ amount, idempotencyKey: `${suffix}-old` }));
      const newSource = await register(movementDto({ amount, idempotencyKey: `${suffix}-new` }));
      const oldId = kind === "payment" ? oldSource.payment.id : oldSource.receipt.id;
      const newId = kind === "payment" ? newSource.payment.id : newSource.receipt.id;
      const sourceField = kind === "payment" ? "paymentId" : "receiptId";
      await environment.commands.recordAllocation(
        allocationDto({
          [sourceField]: oldId,
          amount: moneyDto("60.00", UYU),
          obligation,
          idempotencyKey: `${suffix}-a1`,
        }),
      );
      await environment.commands.cancelMovement(
        cancellationDto({
          targetKind: kind,
          targetId: oldId,
          reason: "duplicate source",
          idempotencyKey: `${suffix}-cancel`,
        }),
      );

      const readView = async () =>
        environment.unitOfWork.run(environment.scope, () =>
          environment.db.session.query(
            `select balance_minor::text as balance_minor
               from treasury.derived_balances
              where obligation_id = $1`,
            [obligation.id],
          ),
        );
      const balanceAfterCancel = async () =>
        (
          await environment.queries.derivedBalance({
            obligationId: obligation.id,
            obligationAmount: amount,
          })
        ).balance;

      assert.deepEqual(await balanceAfterCancel(), moneyDto("100.00", UYU));
      assert.equal((await readView()).rows[0].balance_minor, "10000");

      await environment.commands.recordAllocation(
        allocationDto({
          [sourceField]: newId,
          amount: moneyDto("50.00", UYU),
          obligation,
          idempotencyKey: `${suffix}-a2`,
        }),
      );
      assert.deepEqual(await balanceAfterCancel(), moneyDto("50.00", UYU));
      assert.equal((await readView()).rows[0].balance_minor, "5000");
      void admin;
    }
  });
});
