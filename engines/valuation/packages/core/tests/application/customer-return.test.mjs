import test from "node:test";
import assert from "node:assert/strict";
import { CostingCommands } from "../../dist/index.js";
import {
  ARS,
  USD,
  assertApplicationError,
  assertDomainError,
  assertMoney,
  configure,
  createEnvironment,
  entryDto,
  exchangeRateDto,
  moneyDto,
} from "./support.mjs";

function instrument(baseUnitOfWork) {
  const events = [];
  const unitOfWork = {
    run(scope, work) {
      return baseUnitOfWork.run(scope, (tx) => {
        const view = {
          ...tx,
          configurationLock: {
            async acquireShared() {
              events.push("lock:shared");
              await tx.configurationLock.acquireShared();
            },
            async acquireExclusive() {
              events.push("lock:exclusive");
              await tx.configurationLock.acquireExclusive();
            },
          },
        };
        for (const dataset of ["settings", "methodConfigs", "costStates"]) {
          Object.defineProperty(view, dataset, {
            enumerable: true,
            get() {
              events.push(`read:${dataset}`);
              return tx[dataset];
            },
          });
        }
        return work(view);
      });
    },
  };
  return { unitOfWork, events };
}

test("recordCustomerReturn converts foreign currency (DV3), receives stock and emits outbox v1", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average", currency: USD });
  const dto = entryDto({
    source: { kind: "purchase", referenceId: "customer-return-ars" },
    quantity: "10",
    documentMoney: moneyDto("100000.00", ARS),
    exchangeRate: exchangeRateDto("0.001", ARS, USD),
    occurredAt: "2026-01-10T10:00:00.000Z",
    idempotencyKey: "customer-return-key-1",
  });

  const created = await environment.commands.recordCustomerReturn(dto);
  assert.equal(created.status, "created");
  assert.equal(created.entry.documentMoney.currency.code, "ARS");
  assertMoney(created.entry.functionalMoney, "100.00", USD);
  assert.equal(created.entry.exchangeRate.factor, "0.001");
  assert.equal(created.entry.unitCost, "10.000000000000");

  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "10");
  assertMoney(current.value, "100.00", USD);

  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 1);
  const [message] = outbox;
  assert.equal(message.topic, "valuation.customer-return-cost-recorded");
  assert.equal(message.payloadVersion, 1);
  assert.equal(message.aggregateId, created.entry.id);
  assert.equal(message.payload.payloadVersion, 1);
  assert.equal(message.payload.entryId, created.entry.id);
  assert.equal(message.payload.articleId, "article-1");
  assert.equal(message.payload.warehouseId, "warehouse-1");
  assert.deepEqual(message.payload.source, {
    kind: "purchase",
    referenceId: "customer-return-ars",
  });
  assert.equal(message.payload.quantity, "10");
  assert.deepEqual(message.payload.cost, moneyDto("100.00", USD));
  assert.equal(message.payload.occurredAt, "2026-01-10T10:00:00.000Z");

  const replay = await environment.commands.recordCustomerReturn(dto);
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.entry.id, created.entry.id);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
  assert.equal(
    (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
      .quantity,
    "10",
  );

  const replayBySource = await environment.commands.recordCustomerReturn({
    ...dto,
    idempotencyKey: "customer-return-key-2",
  });
  assert.equal(replayBySource.status, "alreadyRecorded");
  assert.equal(replayBySource.entry.id, created.entry.id);

  await assert.rejects(
    environment.commands.recordCustomerReturn({
      ...dto,
      quantity: "11",
      idempotencyKey: "customer-return-key-3",
    }),
    (error) => assertApplicationError(error, "SourceReferenceConflictError"),
  );
  await assert.rejects(
    environment.commands.recordCustomerReturn({
      ...entryDto({
        source: { kind: "purchase", referenceId: "customer-return-usd" },
        occurredAt: "2026-01-11T10:00:00.000Z",
        idempotencyKey: "customer-return-key-1",
      }),
    }),
    (error) =>
      assertApplicationError(error, "IdempotencyKeyConflictError", "IDEMPOTENCY_KEY_CONFLICT"),
  );
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
  assert.equal(
    (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
      .quantity,
    "10",
  );
});

test("recordCustomerReturn receives into a FIFO layer when the method is FIFO", async () => {
  const environment = createEnvironment({ companyId: "company-fifo-return" });
  await configure(environment, { method: "fifo" });
  const created = await environment.commands.recordCustomerReturn(
    entryDto({
      source: { kind: "movement", referenceId: "customer-return-fifo" },
      quantity: "5",
      documentMoney: moneyDto("500.00"),
      occurredAt: "2026-01-10T10:00:00.000Z",
    }),
  );
  assert.equal(created.status, "created");
  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.method, "fifo");
  assert.equal(current.quantity, "5");
  assertMoney(current.value, "500.00");
  const layers = await environment.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(layers.length, 1);
  assert.equal(layers[0].entryId, created.entry.id);
  assert.equal(layers[0].remainingQuantity, "5");
  assertMoney(layers[0].remainingCost, "500.00");
});

test("recordCustomerReturn requires functional currency and rejects retroactive dates", async () => {
  const missing = createEnvironment({ companyId: "company-no-currency" });
  await configure(missing, { method: "weighted-average", currency: null });
  await assert.rejects(
    missing.commands.recordCustomerReturn(
      entryDto({ source: { kind: "movement", referenceId: "return-no-currency" } }),
    ),
    (error) => assertApplicationError(error, "MissingFunctionalCurrencyError"),
  );
  assert.equal(
    await missing.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }),
    null,
  );

  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average" });
  await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "purchase-1" },
      occurredAt: "2026-01-10T10:00:00.000Z",
    }),
  );
  await assert.rejects(
    environment.commands.recordCustomerReturn(
      entryDto({
        source: { kind: "movement", referenceId: "return-older" },
        occurredAt: "2026-01-09T10:00:00.000Z",
      }),
    ),
    (error) => assertDomainError(error, "RetroactiveMovementDateError"),
  );
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 0);
  assert.equal(
    (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
      .quantity,
    "10",
  );
});

test("recordCustomerReturn takes the shared configuration lock before reading config", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average" });
  const instrumented = instrument(environment.unitOfWork);
  await CostingCommands.recordCustomerReturn(
    instrumented.unitOfWork,
    environment.scope,
    entryDto({ source: { kind: "movement", referenceId: "return-lock" } }),
  );
  assert.equal(instrumented.events[0], "lock:shared");
  const lockIndex = instrumented.events.indexOf("lock:shared");
  const settingsRead = instrumented.events.indexOf("read:settings");
  const configRead = instrumented.events.indexOf("read:methodConfigs");
  assert.ok(settingsRead > lockIndex);
  assert.ok(configRead > lockIndex);
});
