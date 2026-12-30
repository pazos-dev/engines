import test from "node:test";
import assert from "node:assert/strict";

import { AccountId } from "../../dist/index.js";
import {
  accountDto,
  assertApplicationError,
  assertDomainError,
  createEnvironment,
  moneyDto,
  movementDto,
  reconciliationDto,
  USD,
  UYU,
} from "./support.mjs";

test("registerAccount opens an active account and closeAccount closes it", async () => {
  const environment = createEnvironment();
  const opened = await environment.commands.registerAccount(
    accountDto({ kind: "bank", accountingReference: "ledger-100" }),
  );
  assert.equal(opened.status, "created");
  assert.equal(opened.account.kind, "bank");
  assert.equal(opened.account.state, "active");
  assert.equal(opened.account.currency.code, USD.code);
  assert.equal(opened.account.accountingReference, "ledger-100");

  const closed = await environment.commands.closeAccount({
    accountId: opened.account.id,
    idempotencyKey: "close-key-1",
  });
  assert.equal(closed.status, "created");
  assert.equal(closed.account.id, opened.account.id);
  assert.equal(closed.account.state, "closed");

  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 2);
  assert.equal(outbox[0].topic, "treasury.account-registered");
  assert.equal(outbox[1].topic, "treasury.account-closed");
  assert.equal(outbox[0].producer, "treasury");
  assert.equal(outbox[0].payloadVersion, 1);
  assert.equal(outbox[0].payload.payloadVersion, 1);

  await assert.rejects(
    environment.commands.closeAccount({
      accountId: opened.account.id,
      idempotencyKey: "close-key-2",
    }),
    (error) => assertDomainError(error, "AccountAlreadyClosedError"),
  );
});

test("registerAccount replays the recorded result and rejects a changed fingerprint", async () => {
  const environment = createEnvironment();
  const dto = accountDto({ idempotencyKey: "account-key-replay" });

  const first = await environment.commands.registerAccount(dto);
  const replay = await environment.commands.registerAccount(dto);
  assert.equal(first.status, "created");
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.account.id, first.account.id);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);

  await assert.rejects(environment.commands.registerAccount({ ...dto, kind: "bank" }), (error) =>
    assertDomainError(error, "IdempotencyKeyConflictError"),
  );
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
});

test("closeAccount replays the recorded result and rejects a changed fingerprint", async () => {
  const environment = createEnvironment();
  const opened = await environment.commands.registerAccount(accountDto());
  const second = await environment.commands.registerAccount(
    accountDto({ idempotencyKey: "account-key-2" }),
  );
  const dto = { accountId: opened.account.id, idempotencyKey: "close-key-replay" };

  const first = await environment.commands.closeAccount(dto);
  const replay = await environment.commands.closeAccount(dto);
  assert.equal(first.status, "created");
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.account.id, opened.account.id);
  assert.equal(replay.account.state, "closed");

  await assert.rejects(
    environment.commands.closeAccount({
      accountId: second.account.id,
      idempotencyKey: "close-key-replay",
    }),
    (error) => assertDomainError(error, "IdempotencyKeyConflictError"),
  );
});

test("registerPayment registers a movement and emits a versioned outbox event", async () => {
  const environment = createEnvironment();
  const dto = movementDto({
    idempotencyKey: "payment-key-outbox",
    externalReference: "bank-ref-1",
  });

  const first = await environment.commands.registerPayment(dto);
  assert.equal(first.status, "created");
  assert.equal(first.payment.partyId, "party-1");
  assert.equal(first.payment.method, "transfer");
  assert.equal(first.payment.state, "active");
  assert.deepEqual(first.payment.amount, moneyDto("100.00", USD));
  assert.equal(first.payment.externalReference, "bank-ref-1");

  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 1);
  const [message] = outbox;
  assert.equal(message.producer, "treasury");
  assert.equal(message.topic, "treasury.movement-registered");
  assert.equal(message.companyId, environment.scope.companyId);
  assert.equal(message.aggregateId, first.payment.id);
  assert.equal(message.payloadVersion, 1);
  assert.equal(message.payload.payloadVersion, 1);
  assert.equal(message.payload.kind, "payment");
  assert.equal(message.payload.movementId, first.payment.id);
  assert.equal(message.payload.partyId, "party-1");
  assert.deepEqual(message.payload.amount, moneyDto("100.00", USD));
  assert.equal(message.payload.externalReference, "bank-ref-1");

  const replay = await environment.commands.registerPayment(dto);
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.payment.id, first.payment.id);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);

  await assert.rejects(
    environment.commands.registerPayment({ ...dto, amount: moneyDto("120.00", USD) }),
    (error) => assertDomainError(error, "IdempotencyKeyConflictError"),
  );
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
});

test("registerReceipt registers a receipt with its own idempotency record and outbox event", async () => {
  const environment = createEnvironment();
  const dto = movementDto({
    partyId: "customer-1",
    method: "cash",
    date: "2026-01-16",
    amount: moneyDto("80.00", USD),
    idempotencyKey: "receipt-key-1",
  });

  const first = await environment.commands.registerReceipt(dto);
  assert.equal(first.status, "created");
  assert.equal(first.receipt.partyId, "customer-1");
  assert.equal(first.receipt.method, "cash");
  assert.deepEqual(first.receipt.amount, moneyDto("80.00", USD));

  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].topic, "treasury.movement-registered");
  assert.equal(outbox[0].payload.kind, "receipt");
  assert.equal(outbox[0].aggregateId, first.receipt.id);

  const replay = await environment.commands.registerReceipt(dto);
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.receipt.id, first.receipt.id);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);

  await assert.rejects(
    environment.commands.registerReceipt({ ...dto, partyId: "customer-2" }),
    (error) => assertDomainError(error, "IdempotencyKeyConflictError"),
  );
});

test("registerPayment rejects invalid movement input without emitting events", async () => {
  const environment = createEnvironment();
  await assert.rejects(
    environment.commands.registerPayment(
      movementDto({ method: "crypto", idempotencyKey: "invalid-method" }),
    ),
    (error) => assertDomainError(error, "InvalidPaymentMethodError"),
  );
  await assert.rejects(
    environment.commands.registerReceipt(
      movementDto({ date: "2026-02-30", idempotencyKey: "invalid-date" }),
    ),
    (error) => assertDomainError(error, "InvalidReceiptDateError"),
  );
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 0);
  assert.equal((await environment.queries.movements({})).items.length, 0);
});

test("reconcileMovement marks a movement reconciled with optional statement reference", async () => {
  const environment = createEnvironment();
  const payment = await environment.commands.registerPayment(
    movementDto({ idempotencyKey: "payment-reconcile" }),
  );
  const before = await environment.queries.reconciliationStatus({
    targetKind: "payment",
    targetId: payment.payment.id,
  });
  assert.equal(before.reconciled, false);
  assert.equal(before.reconciliation, null);

  const dto = reconciliationDto({
    targetKind: "payment",
    targetId: payment.payment.id,
    statementReference: "statement-1",
    idempotencyKey: "reconcile-key-1",
  });
  const created = await environment.commands.reconcileMovement(dto);
  assert.equal(created.status, "created");
  assert.equal(created.reconciliation.targetKind, "payment");
  assert.equal(created.reconciliation.statementReference, "statement-1");

  const after = await environment.queries.reconciliationStatus({
    targetKind: "payment",
    targetId: payment.payment.id,
  });
  assert.equal(after.reconciled, true);
  assert.equal(after.reconciliation.id, created.reconciliation.id);
  assert.equal(after.reconciliation.statementReference, "statement-1");

  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 2);
  assert.equal(outbox[1].topic, "treasury.movement-reconciled");
  assert.equal(outbox[1].payloadVersion, 1);
  assert.equal(outbox[1].payload.payloadVersion, 1);
  assert.equal(outbox[1].payload.reconciliationId, created.reconciliation.id);
  assert.equal(outbox[1].payload.statementReference, "statement-1");

  const replay = await environment.commands.reconcileMovement(dto);
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.reconciliation.id, created.reconciliation.id);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 2);

  await assert.rejects(
    environment.commands.reconcileMovement({
      ...dto,
      idempotencyKey: "reconcile-key-2",
    }),
    (error) => assertDomainError(error, "ReconciliationAlreadyReconciledError"),
  );
});

test("registerPayment and registerReceipt validate optional account existence, state and currency", async () => {
  const environment = createEnvironment();
  const opened = await environment.commands.registerAccount(
    accountDto({ currency: USD.toJSON(), idempotencyKey: "account-validation" }),
  );

  await assert.rejects(
    environment.commands.registerPayment(
      movementDto({ accountId: "missing-account", idempotencyKey: "pay-missing-account" }),
    ),
    (error) => assertApplicationError(error, "SettlementTargetNotFoundError"),
  );
  await assert.rejects(
    environment.commands.registerReceipt(
      movementDto({ accountId: "missing-account", idempotencyKey: "receipt-missing-account" }),
    ),
    (error) => assertApplicationError(error, "SettlementTargetNotFoundError"),
  );

  await assert.rejects(
    environment.commands.registerPayment(
      movementDto({
        accountId: opened.account.id,
        amount: moneyDto("100.00", UYU),
        idempotencyKey: "pay-account-currency",
      }),
    ),
    (error) => assertDomainError(error, "AccountCurrencyMismatchError"),
  );
  await assert.rejects(
    environment.commands.registerReceipt(
      movementDto({
        accountId: opened.account.id,
        amount: moneyDto("100.00", UYU),
        idempotencyKey: "receipt-account-currency",
      }),
    ),
    (error) => assertDomainError(error, "AccountCurrencyMismatchError"),
  );
  const afterMismatch = await environment.unitOfWork.runRead(environment.scope, (tx) =>
    tx.accounts.findById(new AccountId(opened.account.id)),
  );
  assert.equal(afterMismatch.state, "active");

  const payment = await environment.commands.registerPayment(
    movementDto({ accountId: opened.account.id, idempotencyKey: "pay-with-account" }),
  );
  const receipt = await environment.commands.registerReceipt(
    movementDto({ accountId: opened.account.id, idempotencyKey: "receipt-with-account" }),
  );
  assert.equal(payment.status, "created");
  assert.equal(receipt.status, "created");

  await environment.commands.closeAccount({
    accountId: opened.account.id,
    idempotencyKey: "close-validation-account",
  });
  await assert.rejects(
    environment.commands.registerPayment(
      movementDto({ accountId: opened.account.id, idempotencyKey: "pay-closed-account" }),
    ),
    (error) => assertDomainError(error, "AccountClosedError"),
  );
  await assert.rejects(
    environment.commands.registerReceipt(
      movementDto({ accountId: opened.account.id, idempotencyKey: "receipt-closed-account" }),
    ),
    (error) => assertDomainError(error, "AccountClosedError"),
  );
  const afterRejection = await environment.unitOfWork.runRead(environment.scope, (tx) =>
    tx.accounts.findById(new AccountId(opened.account.id)),
  );
  assert.equal(afterRejection.state, "closed");
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 4);
});

test("reconcileMovement validates target existence and optional statement reference", async () => {
  const environment = createEnvironment();
  const receipt = await environment.commands.registerReceipt(
    movementDto({ idempotencyKey: "receipt-reconcile" }),
  );

  const created = await environment.commands.reconcileMovement(
    reconciliationDto({
      targetKind: "receipt",
      targetId: receipt.receipt.id,
      idempotencyKey: "reconcile-receipt-key",
    }),
  );
  assert.equal(created.reconciliation.statementReference, null);

  await assert.rejects(
    environment.commands.reconcileMovement(
      reconciliationDto({
        targetKind: "payment",
        targetId: "missing-payment",
        idempotencyKey: "reconcile-missing-key",
      }),
    ),
    (error) => assertApplicationError(error, "SettlementTargetNotFoundError"),
  );
});
