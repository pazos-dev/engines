// Escenario 2: concurrencia sobre altas, updates optimistas y contador CAS.
import { elapsedMsSince, errorCode, rate, recordFailure } from "./common.mjs";
import { fullServiceInput } from "./dataset.mjs";
import { summarize } from "./report.mjs";

const MAX_CAS_RETRIES = 500;
const RACE_CREATE_ID = "race-create";
const RACE_SAME_ID = "race-same";
const RACE_UPDATE_ID = "race-update";
const CAS_COUNTER_ID = "cas-counter";

function buildCase({ name, latencies, elapsedMs, detail, failures }) {
  return {
    name,
    ops: latencies.length,
    elapsedMs,
    opsPerSecond: rate(latencies.length, elapsedMs),
    summary: summarize(latencies),
    status: failures.length === 0 ? "PASS" : "FAIL",
    detail: failures.length === 0 ? detail : `${detail}; fallo: ${failures[0]}`,
  };
}

function withLatency(latencies, work) {
  const started = process.hrtime.bigint();

  return work().finally(() => {
    latencies.push(elapsedMsSince(started));
  });
}

function tally(results) {
  const fulfilledValues = [];
  const rejected = new Map();

  for (const result of results) {
    if (result.status === "fulfilled") {
      fulfilledValues.push(result.value);
    } else {
      const code = errorCode(result.reason);
      rejected.set(code, (rejected.get(code) ?? 0) + 1);
    }
  }

  return { fulfilledValues, rejected };
}

function rejectedTotal(rejected) {
  return [...rejected.values()].reduce((sum, count) => sum + count, 0);
}

function rejectedOf(rejected, code) {
  return rejected.get(code) ?? 0;
}

async function conflictingCreates({ target, concurrency, articleIds }) {
  const failures = [];
  const latencies = [];
  const started = process.hrtime.bigint();
  const results = await Promise.allSettled(
    Array.from({ length: concurrency }, (_, index) =>
      withLatency(latencies, () =>
        target.commands.create(
          fullServiceInput({ id: RACE_CREATE_ID, name: `worker-${index}`, articleIds }),
        ),
      ),
    ),
  );
  const elapsedMs = elapsedMsSince(started);
  const { fulfilledValues, rejected } = tally(results);
  const already = rejectedOf(rejected, "SERVICE_ALREADY_EXISTS");

  if (fulfilledValues.length !== 1) {
    recordFailure(failures, `altas exitosas=${fulfilledValues.length}, se esperaba 1`);
  }
  if (already !== concurrency - 1 || rejectedTotal(rejected) !== concurrency - 1) {
    recordFailure(
      failures,
      `rechazos=${rejectedTotal(rejected)} (SERVICE_ALREADY_EXISTS=${already}), se esperaban ${concurrency - 1}`,
    );
  }

  const state = await target.services.stateOf(RACE_CREATE_ID);
  const winner = fulfilledValues[0];

  if (state === null) {
    recordFailure(failures, "el servicio ganador no quedo guardado");
  } else {
    if (state.revision !== 1) {
      recordFailure(failures, `revision esperada 1, observada ${state.revision}`);
    }
    if (winner !== undefined && state.service.name !== winner.name) {
      recordFailure(failures, `guardado con nombre ${state.service.name}, ganador ${winner.name}`);
    }
  }

  return buildCase({
    name: "altas simultaneas mismo id, contenido distinto",
    latencies,
    elapsedMs,
    detail: `guardado=${fulfilledValues.length} SERVICE_ALREADY_EXISTS=${already} ganador=${state?.service.name ?? "?"}`,
    failures,
  });
}

async function identicalCreates({ target, concurrency, articleIds }) {
  const failures = [];
  const latencies = [];
  const input = fullServiceInput({
    id: RACE_SAME_ID,
    name: "mismo contenido",
    articleIds,
  });
  const started = process.hrtime.bigint();
  const results = await Promise.allSettled(
    Array.from({ length: concurrency }, () =>
      withLatency(latencies, () => target.commands.create(input)),
    ),
  );
  const elapsedMs = elapsedMsSince(started);
  const { fulfilledValues, rejected } = tally(results);
  const already = rejectedOf(rejected, "SERVICE_ALREADY_EXISTS");

  for (const [code, count] of rejected) {
    if (code !== "SERVICE_ALREADY_EXISTS") {
      recordFailure(failures, `error inesperado ${code} x${count}`);
    }
  }

  for (const service of fulfilledValues) {
    if (service.id !== RACE_SAME_ID || service.name !== input.name) {
      recordFailure(failures, `alta devolvio servicio inesperado ${service.id}`);
    }
  }

  const state = await target.services.stateOf(RACE_SAME_ID);
  if (state === null) {
    recordFailure(failures, "el servicio no quedo guardado");
  } else {
    if (state.revision !== 1) {
      recordFailure(failures, `revision esperada 1, observada ${state.revision}`);
    }
    if (state.service.id !== RACE_SAME_ID || state.service.name !== input.name) {
      recordFailure(failures, "el servicio guardado no coincide con la entrada");
    }
  }

  const stored = (await target.services.findAll()).filter((service) => service.id === RACE_SAME_ID);
  if (stored.length !== 1) {
    recordFailure(failures, `el servicio quedo guardado ${stored.length} veces`);
  }

  return buildCase({
    name: "altas simultaneas mismo id, mismo contenido",
    latencies,
    elapsedMs,
    detail: `devueltos=${fulfilledValues.length} SERVICE_ALREADY_EXISTS=${already} revision=${state?.revision}`,
    failures,
  });
}

async function optimisticUpdateRace({ target, concurrency, articleIds }) {
  const failures = [];
  const latencies = [];
  await target.commands.create(
    fullServiceInput({ id: RACE_UPDATE_ID, name: "inicial", articleIds }),
  );
  const started = process.hrtime.bigint();
  const results = await Promise.allSettled(
    Array.from({ length: concurrency }, (_, index) =>
      withLatency(latencies, () =>
        target.commands.update(RACE_UPDATE_ID, { name: `w-${index}` }, { expectedRevision: 1 }),
      ),
    ),
  );
  const elapsedMs = elapsedMsSince(started);
  const { fulfilledValues, rejected } = tally(results);
  const stale = rejectedOf(rejected, "SERVICE_STALE");

  if (fulfilledValues.length !== 1) {
    recordFailure(failures, `updates aplicados=${fulfilledValues.length}, se esperaba 1`);
  }
  if (stale !== concurrency - 1 || rejectedTotal(rejected) !== concurrency - 1) {
    recordFailure(
      failures,
      `rechazos=${rejectedTotal(rejected)} (SERVICE_STALE=${stale}), se esperaban ${concurrency - 1}`,
    );
  }

  const state = await target.services.stateOf(RACE_UPDATE_ID);
  const winner = fulfilledValues[0];

  if (state === null) {
    recordFailure(failures, "el servicio no existe despues de la carrera");
  } else {
    if (state.revision !== 2) {
      recordFailure(failures, `revision final esperada 2, observada ${state.revision}`);
    }
    if (winner !== undefined && state.service.name !== winner.name) {
      recordFailure(failures, `guardado con nombre ${state.service.name}, ganador ${winner.name}`);
    }
  }

  return buildCase({
    name: "carrera de updates optimistas",
    latencies,
    elapsedMs,
    detail: `aplicado=${fulfilledValues.length} SERVICE_STALE=${stale} ganador=${state?.service.name ?? "?"} revision=${state?.revision}`,
    failures,
  });
}

async function updateWithRetry(target, id, name) {
  for (let attempt = 0; attempt <= MAX_CAS_RETRIES; attempt += 1) {
    const state = await target.services.stateOf(id);
    if (state === null) {
      throw new Error(`no existe ${id}`);
    }

    try {
      return await target.commands.update(id, { name }, { expectedRevision: state.revision });
    } catch (error) {
      if (errorCode(error) === "SERVICE_STALE" && attempt < MAX_CAS_RETRIES) {
        continue;
      }
      throw error;
    }
  }

  throw new Error(`se agotaron los reintentos para ${name}`);
}

async function casCounter({ target, concurrency, iterations, articleIds }) {
  const failures = [];
  const latencies = [];
  await target.commands.create(
    fullServiceInput({ id: CAS_COUNTER_ID, name: "contador 0", articleIds }),
  );
  let successful = 0;
  const started = process.hrtime.bigint();

  const worker = async (workerIndex) => {
    for (let iteration = 0; iteration < iterations; iteration += 1) {
      const name = `cas-w${workerIndex}-i${iteration}`;
      const opStart = process.hrtime.bigint();
      try {
        const updated = await updateWithRetry(target, CAS_COUNTER_ID, name);
        if (updated.name !== name) {
          recordFailure(
            failures,
            `w${workerIndex} i${iteration}: nombre ${updated.name}, se esperaba ${name}`,
          );
          continue;
        }
        latencies.push(elapsedMsSince(opStart));
        successful += 1;
      } catch (error) {
        recordFailure(failures, `w${workerIndex} i${iteration}: ${errorCode(error)}`);
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, (_, index) => worker(index)));
  const elapsedMs = elapsedMsSince(started);
  const expectedRevision = 1 + concurrency * iterations;
  const state = await target.services.stateOf(CAS_COUNTER_ID);
  const expectedOps = concurrency * iterations;

  if (state?.revision !== expectedRevision) {
    recordFailure(
      failures,
      `revision final ${String(state?.revision)}, se esperaba ${expectedRevision}`,
    );
  }
  if (state !== null && !/^cas-w\d+-i\d+$/.test(state.service.name)) {
    recordFailure(failures, `nombre final inesperado ${state.service.name}`);
  }
  if (successful !== expectedOps) {
    recordFailure(failures, `updates exitosos=${successful}, se esperaban ${expectedOps}`);
  }

  return buildCase({
    name: "contador CAS con reintentos",
    latencies,
    elapsedMs,
    detail: `exitosos=${successful}/${expectedOps}, revision=${String(state?.revision)} (esperada ${expectedRevision})`,
    failures,
  });
}

export async function runConcurrency({ target, concurrency, iterations, articleIds }) {
  const cases = [
    await conflictingCreates({ target, concurrency, articleIds }),
    await identicalCreates({ target, concurrency, articleIds }),
    await optimisticUpdateRace({ target, concurrency, articleIds }),
    await casCounter({ target, concurrency, iterations, articleIds }),
  ];

  return {
    cases,
    failures: cases.filter((item) => item.status === "FAIL").map((item) => item.detail),
    passed: cases.every((item) => item.status === "PASS"),
  };
}
