import test from "node:test";
import assert from "node:assert/strict";
import { CostingCommands } from "../../dist/index.js";
import {
  adjustmentDto,
  configure,
  createEnvironment,
  entryDto,
  issueDto,
  seedWeightedStock,
  USD,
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

function firstReadIndex(events) {
  return events.findIndex((event) => event.startsWith("read:"));
}

test("configuration commands take the exclusive lock before reading or writing", async () => {
  const environment = createEnvironment();
  await environment.commands.setCurrency(USD);

  const setMethod = instrument(environment.unitOfWork);
  await CostingCommands.setMethodConfig(setMethod.unitOfWork, environment.scope, {
    method: "weighted-average",
  });
  assert.equal(setMethod.events[0], "lock:exclusive");
  assert.ok(setMethod.events.indexOf("lock:exclusive") < firstReadIndex(setMethod.events));

  const setCurrency = instrument(environment.unitOfWork);
  await CostingCommands.setFunctionalCurrency(setCurrency.unitOfWork, environment.scope, {
    currency: USD.toJSON(),
  });
  assert.equal(setCurrency.events[0], "lock:exclusive");
  assert.ok(setCurrency.events.indexOf("lock:exclusive") < firstReadIndex(setCurrency.events));
});

test("recordEntry takes the shared configuration lock before reading config", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average" });

  const instrumented = instrument(environment.unitOfWork);
  await CostingCommands.recordEntry(
    instrumented.unitOfWork,
    environment.scope,
    entryDto({ idempotencyKey: "lock-entry-key" }),
  );

  assert.equal(instrumented.events[0], "lock:shared");
  const lockIndex = instrumented.events.indexOf("lock:shared");
  const settingsRead = instrumented.events.indexOf("read:settings");
  const configRead = instrumented.events.indexOf("read:methodConfigs");
  assert.ok(settingsRead > lockIndex);
  assert.ok(configRead > lockIndex);
});

test("issue, adjustment and closePeriod commands do not take the configuration lock", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);

  const issue = instrument(environment.unitOfWork);
  await CostingCommands.recordIssue(
    issue.unitOfWork,
    environment.scope,
    issueDto({ referenceId: "lock-check-sale" }),
  );
  assert.ok(!issue.events.some((event) => event.startsWith("lock:")));

  const adjustment = instrument(environment.unitOfWork);
  await CostingCommands.recordAdjustment(
    adjustment.unitOfWork,
    environment.scope,
    adjustmentDto({ idempotencyKey: "lock-check-adjustment" }),
  );
  assert.ok(!adjustment.events.some((event) => event.startsWith("lock:")));

  const closed = instrument(environment.unitOfWork);
  await CostingCommands.closePeriod(closed.unitOfWork, environment.scope, {
    startsAt: "2026-03-01T00:00:00.000Z",
    endsAt: "2026-04-01T00:00:00.000Z",
  });
  assert.ok(!closed.events.some((event) => event.startsWith("lock:")));
});
