import test from "node:test";
import assert from "node:assert/strict";

import {
  accountDto,
  allocationDto,
  cancellationDto,
  createMemoryEnvironment,
  createPostgresEnvironment,
  moneyDto,
  movementDto,
  obligationDto,
  rateDto,
  reconciliationDto,
  USD,
  UYU,
} from "./support/environment.mjs";
import { withDatabase } from "./support/database.mjs";

async function attempt(work) {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, name: error?.name, code: error?.code };
  }
}

async function runScenario(environment) {
  const accountInput = accountDto({
    kind: "bank",
    accountingReference: "ledger-100",
    idempotencyKey: "account-1",
  });
  const account = await environment.commands.registerAccount(accountInput);
  const accountReplay = await environment.commands.registerAccount(accountInput);
  const accountConflict = await attempt(() =>
    environment.commands.registerAccount({ ...accountInput, kind: "cash" }),
  );
  const paymentInput = movementDto({
    accountId: account.account.id,
    amount: moneyDto("100.00", USD),
    externalReference: "ref-1",
    idempotencyKey: "payment-1",
  });
  const payment = await environment.commands.registerPayment(paymentInput);
  const paymentReplay = await environment.commands.registerPayment(paymentInput);
  const paymentConflict = await attempt(() =>
    environment.commands.registerPayment({
      ...paymentInput,
      amount: moneyDto("120.00", USD),
    }),
  );

  const closeInput = { accountId: account.account.id, idempotencyKey: "account-close-1" };
  const closed = await environment.commands.closeAccount(closeInput);
  const closedReplay = await environment.commands.closeAccount(closeInput);
  const closedPayment = await attempt(() =>
    environment.commands.registerPayment(
      movementDto({
        accountId: account.account.id,
        amount: moneyDto("100.00", USD),
        idempotencyKey: "payment-closed-account",
      }),
    ),
  );

  const receipt = await environment.commands.registerReceipt(
    movementDto({
      partyId: "customer-1",
      method: "cash",
      date: "2026-01-16",
      amount: moneyDto("80.00", UYU),
      idempotencyKey: "receipt-1",
    }),
  );

  const fxAllocationInput = allocationDto({
    paymentId: payment.payment.id,
    amount: moneyDto("10.00", USD),
    obligation: obligationDto({
      id: "obligation-fx",
      partyId: "party-1",
      documentId: "invoice-1",
      dueDate: "2026-02-01",
      obligationAmount: moneyDto("500.00", UYU),
    }),
    exchangeRate: rateDto("40.5", USD, UYU),
    idempotencyKey: "allocation-fx",
  });
  const fxAllocation = await environment.commands.recordAllocation(fxAllocationInput);
  const fxReplay = await environment.commands.recordAllocation(fxAllocationInput);

  const receiptAllocation = await environment.commands.recordAllocation(
    allocationDto({
      receiptId: receipt.receipt.id,
      date: "2026-01-17",
      amount: moneyDto("30.00", UYU),
      obligation: obligationDto({
        id: "obligation-receipt",
        partyId: "customer-1",
        direction: "receivable",
        obligationAmount: moneyDto("50.00", UYU),
      }),
      idempotencyKey: "allocation-receipt",
    }),
  );

  const overPayment = await attempt(() =>
    environment.commands.recordAllocation(
      allocationDto({
        paymentId: payment.payment.id,
        date: "2026-01-17",
        amount: moneyDto("95.00", USD),
        obligation: obligationDto({
          id: "obligation-over",
          obligationAmount: moneyDto("1000.00", UYU),
        }),
        exchangeRate: rateDto("40.5", USD, UYU),
        idempotencyKey: "allocation-over",
      }),
    ),
  );

  const cancelInput = cancellationDto({
    targetKind: "allocation",
    targetId: receiptAllocation.allocation.id,
    reason: "wrong obligation",
    idempotencyKey: "cancel-1",
  });
  const cancellation = await environment.commands.cancelMovement(cancelInput);
  const cancellationReplay = await environment.commands.cancelMovement(cancelInput);
  const cancelAgain = await attempt(() =>
    environment.commands.cancelMovement({
      ...cancelInput,
      idempotencyKey: "cancel-2",
    }),
  );

  const reconcileInput = reconciliationDto({
    targetKind: "payment",
    targetId: payment.payment.id,
    statementReference: "statement-1",
    idempotencyKey: "reconcile-1",
  });
  const reconciliation = await environment.commands.reconcileMovement(reconcileInput);
  const reconciliationReplay = await environment.commands.reconcileMovement(reconcileInput);
  const reconciliationStatus = await environment.queries.reconciliationStatus({
    targetKind: "payment",
    targetId: payment.payment.id,
  });
  const unreconciledStatus = await environment.queries.reconciliationStatus({
    targetKind: "receipt",
    targetId: receipt.receipt.id,
  });

  const fxBalance = await environment.queries.derivedBalance({
    obligationId: "obligation-fx",
    obligationAmount: moneyDto("500.00", UYU),
    noteAmounts: [moneyDto("20.00", UYU)],
  });
  const receiptBalance = await environment.queries.derivedBalance({
    obligationId: "obligation-receipt",
    obligationAmount: moneyDto("50.00", UYU),
  });
  const negativeBalance = await attempt(() =>
    environment.queries.derivedBalance({
      obligationId: "obligation-fx",
      obligationAmount: moneyDto("100.00", UYU),
    }),
  );

  const movementsFirst = await environment.queries.movements({ limit: 1 });
  const movementsSecond = await environment.queries.movements({
    cursor: movementsFirst.nextCursor,
    limit: 10,
  });
  const availability = await environment.queries.movementAvailability({});
  const advances = await environment.queries.movementAvailability({ advanceOnly: true });

  return {
    account,
    accountReplay,
    accountConflict,
    closed,
    closedReplay,
    payment,
    paymentReplay,
    paymentConflict,
    closedPayment,
    receipt,
    fxAllocation,
    fxReplay,
    receiptAllocation,
    overPayment,
    cancellation,
    cancellationReplay,
    cancelAgain,
    reconciliation,
    reconciliationReplay,
    reconciliationStatus,
    unreconciledStatus,
    fxBalance,
    receiptBalance,
    negativeBalance,
    movementsFirst,
    movementsSecond,
    availability,
    advances,
  };
}

function normalizeOutbox(messages) {
  return messages
    .map((message) => ({
      producer: message.producer,
      messageId: message.messageId,
      topic: message.topic,
      companyId: message.companyId,
      aggregateId: message.aggregateId,
      idempotencyKey: message.idempotencyKey,
      payloadVersion: message.payloadVersion,
      payload: message.payload,
      status: message.status,
    }))
    .toSorted((left, right) => left.messageId.localeCompare(right.messageId));
}

test("parity: memory and postgres agree on commands, queries, errors and outbox", async () => {
  await withDatabase(async ({ admin, app }) => {
    const memory = createMemoryEnvironment({ companyId: "company-a" });
    const postgres = createPostgresEnvironment(app, { companyId: "company-a" });

    const memoryResult = await runScenario(memory);
    const postgresResult = await runScenario(postgres);
    assert.deepEqual(postgresResult, memoryResult);

    const outboxRows = await admin.query(
      `select producer, id as message_id, topic, company_id, aggregate_id, idempotency_key,
              payload, payload ->> 'payloadVersion' as payload_version, status
         from treasury.outbox_message
        where company_id = 'company-a'`,
    );
    const postgresOutbox = outboxRows.rows.map((row) => ({
      producer: row.producer,
      messageId: row.message_id,
      topic: row.topic,
      companyId: row.company_id,
      aggregateId: row.aggregate_id,
      idempotencyKey: row.idempotency_key,
      payloadVersion: Number(row.payload_version),
      payload: row.payload,
      status: row.status,
    }));
    const memoryOutbox = memory.store.listOutboxMessages(memory.scope);
    assert.deepEqual(normalizeOutbox(postgresOutbox), normalizeOutbox(memoryOutbox));
    assert.ok(memoryOutbox.some((message) => message.payloadVersion === 1));
  });
});

test("parity: foreign-currency rate stays frozen exactly in stored allocation rows", async () => {
  await withDatabase(async ({ admin, app }) => {
    const postgres = createPostgresEnvironment(app, { companyId: "company-fx" });
    const payment = await postgres.commands.registerPayment(
      movementDto({ amount: moneyDto("10.00", USD), idempotencyKey: "fx-payment" }),
    );
    const created = await postgres.commands.recordAllocation(
      allocationDto({
        paymentId: payment.payment.id,
        amount: moneyDto("10.00", USD),
        obligation: obligationDto({
          id: "obligation-fx",
          obligationAmount: moneyDto("500.00", UYU),
        }),
        exchangeRate: rateDto("40.125", USD, UYU),
        idempotencyKey: "fx-allocation",
      }),
    );
    assert.equal(created.allocation.exchangeRate.factor, "40.125");
    assert.deepEqual(created.allocation.appliedAmount, moneyDto("401.25", UYU));

    const row = await admin.query(
      `select amount_minor, amount_currency_code, applied_amount_minor, applied_currency_code,
              exchange_factor::text as exchange_factor, exchange_from_code, exchange_to_code
         from treasury.allocations
        where company_id = 'company-fx'`,
    );
    assert.equal(row.rows.length, 1);
    assert.equal(row.rows[0].amount_minor, "1000");
    assert.equal(row.rows[0].amount_currency_code, "USD");
    assert.equal(row.rows[0].applied_amount_minor, "40125");
    assert.equal(row.rows[0].applied_currency_code, "UYU");
    assert.equal(row.rows[0].exchange_factor, "40.125");
    assert.equal(row.rows[0].exchange_from_code, "USD");
    assert.equal(row.rows[0].exchange_to_code, "UYU");

    const replay = await postgres.commands.recordAllocation(
      allocationDto({
        paymentId: payment.payment.id,
        amount: moneyDto("10.00", USD),
        obligation: obligationDto({
          id: "obligation-fx",
          obligationAmount: moneyDto("500.00", UYU),
        }),
        exchangeRate: rateDto("40.125", USD, UYU),
        idempotencyKey: "fx-allocation",
      }),
    );
    assert.equal(replay.status, "alreadyRecorded");
    assert.equal(replay.allocation.id, created.allocation.id);
  });
});
