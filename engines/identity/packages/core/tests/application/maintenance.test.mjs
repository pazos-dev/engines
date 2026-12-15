import assert from "node:assert/strict";
import test from "node:test";

import {
  ApplicationError,
  DEFAULT_MAINTENANCE_BATCH_SIZE,
  MAX_MAINTENANCE_BATCH_SIZE,
  MaintenanceError,
  PruneSecurityAudit,
  PurgeConsumedChallenges,
  PurgeDeletedAccountSecrets,
  PurgeEndedSessions,
  PurgeExpiredIdempotencyKeys,
  PurgeExpiredInvitations,
} from "../../dist/index.js";

const NOW = new Date("2026-05-01T12:00:00.000Z");
const fixedClock = (instant = NOW) => ({ now: () => new Date(instant) });
const brokenClock = () => ({ now: () => new Date(Number.NaN) });

const RETENTION_USE_CASES = [
  {
    name: "PurgeEndedSessions",
    method: "purgeEndedSessions",
    run: (store, config) => PurgeEndedSessions.execute(store, config),
  },
  {
    name: "PurgeExpiredInvitations",
    method: "purgeExpiredInvitations",
    run: (store, config) => PurgeExpiredInvitations.execute(store, config),
  },
  {
    name: "PurgeConsumedChallenges",
    method: "purgeConsumedChallenges",
    run: (store, config) => PurgeConsumedChallenges.execute(store, config),
  },
  {
    name: "PurgeExpiredIdempotencyKeys",
    method: "purgeExpiredIdempotencyKeys",
    run: (store, config) => PurgeExpiredIdempotencyKeys.execute(store, config),
  },
  {
    name: "PruneSecurityAudit",
    method: "pruneSecurityAudit",
    run: (store, config) => PruneSecurityAudit.execute(store, config),
  },
];

function createMaintenanceStore() {
  const calls = [];
  const answers = new Map();
  const record =
    (method) =>
    async (...args) => {
      calls.push({ method, args });
      return answers.get(method) ?? 0;
    };

  return {
    calls,
    answer(method, value) {
      answers.set(method, value);
    },
    store: {
      purgeEndedSessions: record("purgeEndedSessions"),
      purgeExpiredInvitations: record("purgeExpiredInvitations"),
      purgeConsumedChallenges: record("purgeConsumedChallenges"),
      purgeExpiredIdempotencyKeys: record("purgeExpiredIdempotencyKeys"),
      pruneSecurityAudit: record("pruneSecurityAudit"),
      purgeDeletedAccountSecrets: record("purgeDeletedAccountSecrets"),
    },
  };
}

async function rejectsNamed(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ApplicationError, `expected an ApplicationError, got ${error.name}`);
    assert.ok(error instanceof MaintenanceError, `expected MaintenanceError, got ${error.name}`);
    assert.equal(error.name, name);
    return true;
  });
}

test("maintenance use cases reject invalid retention, batch size and clock before touching the store", async () => {
  assert.ok(MAX_MAINTENANCE_BATCH_SIZE >= DEFAULT_MAINTENANCE_BATCH_SIZE);
  assert.ok(DEFAULT_MAINTENANCE_BATCH_SIZE >= 1);

  for (const useCase of RETENTION_USE_CASES) {
    for (const retentionMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "60000"]) {
      const world = createMaintenanceStore();

      await rejectsNamed(
        useCase.run(world.store, {
          retentionMs,
          batchSize: 10,
          clock: fixedClock(),
        }),
        "InvalidMaintenanceRetentionError",
      );
      assert.equal(
        world.calls.length,
        0,
        `${useCase.name} no toca el almacen con retencion invalida`,
      );
    }

    for (const batchSize of [0, -1, 1.5, MAX_MAINTENANCE_BATCH_SIZE + 1, "10"]) {
      const world = createMaintenanceStore();

      await rejectsNamed(
        useCase.run(world.store, {
          retentionMs: 60_000,
          batchSize,
          clock: fixedClock(),
        }),
        "InvalidMaintenanceBatchSizeError",
      );
      assert.equal(world.calls.length, 0, `${useCase.name} no toca el almacen con lote invalido`);
    }

    const world = createMaintenanceStore();

    await rejectsNamed(
      useCase.run(world.store, {
        retentionMs: 60_000,
        batchSize: 10,
        clock: brokenClock(),
      }),
      "InvalidMaintenanceClockError",
    );
    assert.equal(world.calls.length, 0, `${useCase.name} no toca el almacen con reloj invalido`);
  }
});

test("each retention sweep derives the cutoff from now minus retention and returns only the count", async () => {
  const retentionMs = 30_000;

  for (const useCase of RETENTION_USE_CASES) {
    const world = createMaintenanceStore();
    world.answer(useCase.method, 3);

    const result = await useCase.run(world.store, {
      retentionMs,
      batchSize: 25,
      clock: fixedClock(),
    });

    assert.deepEqual(result, { deleted: 3 });
    assert.deepEqual(Object.keys(result), ["deleted"]);
    assert.equal(world.calls.length, 1);
    assert.equal(world.calls[0].method, useCase.method);
    assert.equal(world.calls[0].args.length, 1);

    const [batch] = world.calls[0].args;

    assert.equal(batch.cutoff.getTime(), NOW.getTime() - retentionMs);
    assert.equal(batch.limit, 25);
  }
});

test("maintenance uses the bounded default batch size when the host omits it", async () => {
  const world = createMaintenanceStore();
  world.answer("purgeEndedSessions", 2);

  const result = await PurgeEndedSessions.execute(world.store, {
    retentionMs: 1_000,
    clock: fixedClock(),
  });

  assert.deepEqual(result, { deleted: 2 });
  assert.equal(world.calls[0].args[0].limit, DEFAULT_MAINTENANCE_BATCH_SIZE);
});

test("purging deleted account secrets validates its config and forwards only the batch limit", async () => {
  const world = createMaintenanceStore();
  world.answer("purgeDeletedAccountSecrets", 4);

  const result = await PurgeDeletedAccountSecrets.execute(world.store, {
    retentionMs: 60_000,
    batchSize: 7,
    clock: fixedClock(),
  });

  assert.deepEqual(result, { deleted: 4 });
  assert.deepEqual(Object.keys(result), ["deleted"]);
  assert.equal(world.calls.length, 1);
  assert.equal(world.calls[0].method, "purgeDeletedAccountSecrets");
  assert.deepEqual(world.calls[0].args, [7]);

  for (const batchSize of [0, -1, MAX_MAINTENANCE_BATCH_SIZE + 1]) {
    const invalid = createMaintenanceStore();

    await rejectsNamed(
      PurgeDeletedAccountSecrets.execute(invalid.store, {
        retentionMs: 60_000,
        batchSize,
        clock: fixedClock(),
      }),
      "InvalidMaintenanceBatchSizeError",
    );
    assert.equal(invalid.calls.length, 0);
  }

  for (const retentionMs of [0, -1, 1.5]) {
    const invalid = createMaintenanceStore();

    await rejectsNamed(
      PurgeDeletedAccountSecrets.execute(invalid.store, {
        retentionMs,
        batchSize: 7,
        clock: fixedClock(),
      }),
      "InvalidMaintenanceRetentionError",
    );
    assert.equal(invalid.calls.length, 0);
  }

  const broken = createMaintenanceStore();

  await rejectsNamed(
    PurgeDeletedAccountSecrets.execute(broken.store, {
      retentionMs: 60_000,
      clock: brokenClock(),
    }),
    "InvalidMaintenanceClockError",
  );
  assert.equal(broken.calls.length, 0);
});
