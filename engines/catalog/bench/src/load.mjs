// Escenario 3: siembra de servicios y carga concurrente con mezcla balanceada.
import { elapsedMsSince, errorCode, rate, recordFailure } from "./common.mjs";
import {
  createRandom,
  fullServiceInput,
  makeServiceInputs,
  randomCategoryId,
  randomEquipment,
  randomSearchText,
  toService,
} from "./dataset.mjs";
import { summarize } from "./report.mjs";

const OPERATIONS = Object.freeze([
  "search",
  "offeredTo",
  "resolveFor",
  "create",
  "update",
  "retryStale",
  "delete",
]);
const SEARCH_LIMIT = 20;

async function createWorker({ target, index, articleIds, seed }) {
  const anchorId = `load-anchor-${index}`;
  await target.commands.create(
    fullServiceInput({ id: anchorId, name: `Servicio de carga ${index}`, articleIds }),
  );

  const retryInput = { name: `Servicio de carga ${index} v1` };
  await target.commands.update(anchorId, retryInput, { expectedRevision: 1 });

  const extraId = `load-extra-${index}-0`;
  await target.commands.create(
    fullServiceInput({ id: extraId, name: `Repuesto de carga ${index}`, articleIds }),
  );

  return {
    anchorId,
    lastRetry: { input: retryInput, expectedRevision: 1 },
    extras: [extraId],
    sequence: 0,
    updateSequence: 1,
    rng: createRandom((seed ^ Math.imul(index + 1, 0x85ebca6b)) >>> 0),
  };
}

async function runOperation({ operation, target, worker, index, articleIds, seededIds }) {
  switch (operation) {
    case "search": {
      const page = await target.queries.search({
        text: randomSearchText(worker.rng),
        limit: SEARCH_LIMIT,
      });
      if (!Array.isArray(page.items)) {
        throw new Error("search no devolvio items");
      }
      return;
    }
    case "offeredTo": {
      const page = await target.queries.offeredTo(randomCategoryId(worker.rng), {
        limit: SEARCH_LIMIT,
      });
      if (!Array.isArray(page.items)) {
        throw new Error("offeredTo no devolvio items");
      }
      return;
    }
    case "resolveFor": {
      const serviceId = seededIds[worker.rng.int(0, seededIds.length - 1)];
      const resolution = await target.queries.resolveFor(serviceId, randomEquipment(worker.rng));
      if (resolution?.service?.id !== serviceId) {
        throw new Error(`resolveFor devolvio ${String(resolution?.service?.id)}`);
      }
      return;
    }
    case "create": {
      worker.sequence += 1;
      const id = `load-created-${index}-${worker.sequence}`;
      const created = await target.commands.create(
        fullServiceInput({
          id,
          name: `Servicio cargado ${index}-${worker.sequence}`,
          articleIds,
        }),
      );
      worker.extras.push(created.id);
      return;
    }
    case "update": {
      const state = await target.services.stateOf(worker.anchorId);
      if (state === null) {
        throw new Error(`no existe ${worker.anchorId}`);
      }
      worker.updateSequence += 1;
      const input = { name: `Servicio de carga ${index} v${worker.updateSequence}` };
      await target.commands.update(worker.anchorId, input, {
        expectedRevision: state.revision,
      });
      worker.lastRetry = { input, expectedRevision: state.revision };
      return;
    }
    case "retryStale": {
      const retried = await target.commands.update(worker.anchorId, worker.lastRetry.input, {
        expectedRevision: worker.lastRetry.expectedRevision,
      });
      if (retried.id !== worker.anchorId) {
        throw new Error(`retryStale devolvio ${retried.id}`);
      }
      return;
    }
    case "delete": {
      let id = worker.extras.pop();
      if (id === undefined) {
        worker.sequence += 1;
        const created = await target.commands.create(
          fullServiceInput({
            id: `load-created-${index}-${worker.sequence}`,
            name: `Servicio descartable ${index}-${worker.sequence}`,
            articleIds,
          }),
        );
        id = created.id;
      }
      await target.commands.remove(id);
      return;
    }
    default:
      throw new Error(`operacion desconocida ${operation}`);
  }
}

function createMetrics() {
  return new Map(
    OPERATIONS.map((name) => [name, { name, latencies: [], errors: 0, errorCodes: new Map() }]),
  );
}

function recordMetric(metrics, operation, latencyMs, error) {
  const metric = metrics.get(operation);
  metric.latencies.push(latencyMs);
  if (error === null) {
    return;
  }

  metric.errors += 1;
  const code = errorCode(error);
  metric.errorCodes.set(code, (metric.errorCodes.get(code) ?? 0) + 1);
}

async function runWorker({
  target,
  worker,
  index,
  articleIds,
  seededIds,
  metrics,
  failures,
  started,
  durationMs,
}) {
  let sequence = 0;

  while (elapsedMsSince(started) < durationMs) {
    const operation = OPERATIONS[(sequence + index) % OPERATIONS.length];
    sequence += 1;
    const opStart = process.hrtime.bigint();
    let error = null;

    try {
      await runOperation({ operation, target, worker, index, articleIds, seededIds });
    } catch (caught) {
      error = caught;
      recordFailure(failures, `${operation}: ${errorCode(caught)}`);
    }

    recordMetric(metrics, operation, elapsedMsSince(opStart), error);
  }
}

function tableRowsOf(metrics, elapsedMs) {
  return OPERATIONS.map((name) => {
    const metric = metrics.get(name);
    const count = metric.latencies.length;

    return {
      name,
      count,
      opsPerSecond: rate(count, elapsedMs),
      errors: metric.errors,
      summary: summarize(metric.latencies),
    };
  });
}

function totalRowOf(metrics, elapsedMs) {
  const latencies = OPERATIONS.flatMap((name) => metrics.get(name).latencies);
  const errors = OPERATIONS.reduce((sum, name) => sum + metrics.get(name).errors, 0);

  return {
    name: "total",
    count: latencies.length,
    opsPerSecond: rate(latencies.length, elapsedMs),
    errors,
    summary: summarize(latencies),
  };
}

function errorLinesOf(metrics) {
  const lines = [];

  for (const name of OPERATIONS) {
    const metric = metrics.get(name);
    if (metric.errors === 0) {
      continue;
    }

    const codes = [...metric.errorCodes.entries()].map(([code, count]) => `${code} x${count}`);
    lines.push(`${name}: ${metric.errors} errores (${codes.join(", ")})`);
  }

  return lines;
}

export async function runLoad({ target, rows, concurrency, durationSeconds, seed, articleIds }) {
  const failures = [];
  const beforeCount = (await target.services.findAll()).length;
  const inputs = makeServiceInputs(rows, { startIndex: 1, seed, articleIds });
  const seededIds = inputs.map((input) => input.id);

  const seedStarted = process.hrtime.bigint();
  for (const input of inputs) {
    await target.services.insert(toService(input));
  }
  const seedElapsedMs = elapsedMsSince(seedStarted);

  const workers = [];
  for (let index = 0; index < concurrency; index += 1) {
    workers.push(await createWorker({ target, index, articleIds, seed }));
  }

  const metrics = createMetrics();
  const started = process.hrtime.bigint();
  const durationMs = durationSeconds * 1000;

  await Promise.all(
    workers.map((worker, index) =>
      runWorker({
        target,
        worker,
        index,
        articleIds,
        seededIds,
        metrics,
        failures,
        started,
        durationMs,
      }),
    ),
  );

  const elapsedMs = elapsedMsSince(started);

  let cleaned = 0;
  for (const worker of workers) {
    for (const id of worker.extras.splice(0)) {
      await target.commands.remove(id);
      cleaned += 1;
    }
  }

  const afterCount = (await target.services.findAll()).length;
  const expectedCount = beforeCount + rows + concurrency;
  if (afterCount !== expectedCount) {
    recordFailure(failures, `conteo final ${afterCount}, esperado ${expectedCount}`);
  }

  return {
    rows,
    seeding: { rows, elapsedMs: seedElapsedMs, opsPerSecond: rate(rows, seedElapsedMs) },
    elapsedMs,
    table: tableRowsOf(metrics, elapsedMs),
    total: totalRowOf(metrics, elapsedMs),
    finalCount: { before: beforeCount, expected: expectedCount, after: afterCount, cleaned },
    errorLines: errorLinesOf(metrics),
    failures,
    passed: failures.length === 0,
  };
}
