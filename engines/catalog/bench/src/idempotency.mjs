// Escenario 1: idempotencia de altas y actualizaciones con revision optimista.
import { elapsedMsSince, errorCode, rate, recordFailure, sameServiceContent } from "./common.mjs";
import { fullServiceInput } from "./dataset.mjs";
import { summarize } from "./report.mjs";

const SERVICE_ID = "idem-create";
const ORIGINAL_NAME = "Cambio de pantalla Samsung A02";
const UPDATE_NAME = "otro";
const ESTIMATED_TIME_MIN = 30;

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

async function idempotentCreate({ target, iterations, articleIds }) {
  const failures = [];
  const input = fullServiceInput({ id: SERVICE_ID, name: ORIGINAL_NAME, articleIds });
  const created = await target.commands.create(input);
  const latencies = [];
  const started = process.hrtime.bigint();

  for (let index = 0; index < iterations; index += 1) {
    const callStart = process.hrtime.bigint();
    try {
      const retried = await target.commands.create(input);
      if (!sameServiceContent(retried, created)) {
        recordFailure(failures, `reintento ${index}: contenido distinto`);
      }
    } catch (error) {
      recordFailure(failures, `reintento ${index}: rechazo ${errorCode(error)}`);
    }
    latencies.push(elapsedMsSince(callStart));
  }

  const elapsedMs = elapsedMsSince(started);
  const state = await target.services.stateOf(SERVICE_ID);
  if (state?.revision !== 1) {
    recordFailure(failures, `revision esperada 1, observada ${String(state?.revision)}`);
  }

  return buildCase({
    name: "alta idempotente (mismo contenido)",
    latencies,
    elapsedMs,
    detail: `reintentos=${iterations}, revision=${String(state?.revision)}`,
    failures,
  });
}

async function conflictingCreate({ target, iterations, articleIds }) {
  const failuresHere = [];
  const input = fullServiceInput({
    id: SERVICE_ID,
    name: "Cambio de pantalla distinto",
    articleIds,
  });
  const latencies = [];
  let rejected = 0;
  const started = process.hrtime.bigint();

  for (let index = 0; index < iterations; index += 1) {
    const callStart = process.hrtime.bigint();
    try {
      await target.commands.create(input);
      recordFailure(failuresHere, `intento ${index}: acepto contenido distinto`);
    } catch (error) {
      if (errorCode(error) === "SERVICE_ALREADY_EXISTS") {
        rejected += 1;
      } else {
        recordFailure(failuresHere, `intento ${index}: codigo ${errorCode(error)}`);
      }
    }
    latencies.push(elapsedMsSince(callStart));
  }

  const elapsedMs = elapsedMsSince(started);
  const state = await target.services.stateOf(SERVICE_ID);
  if (state?.revision !== 1) {
    recordFailure(failuresHere, `revision esperada 1, observada ${String(state?.revision)}`);
  }
  if (state?.service.name !== ORIGINAL_NAME) {
    recordFailure(failuresHere, `nombre guardado cambio a ${String(state?.service.name)}`);
  }

  return buildCase({
    name: "alta mismo id, distinto contenido",
    latencies,
    elapsedMs,
    detail: `SERVICE_ALREADY_EXISTS=${rejected}/${iterations}, revision=${String(state?.revision)}`,
    failures: failuresHere,
  });
}

async function retriedUpdate({ target, iterations }) {
  const failuresHere = [];
  const expectation = { expectedRevision: 1 };
  const update = { estimatedTimeMin: ESTIMATED_TIME_MIN };
  const updated = await target.commands.update(SERVICE_ID, update, expectation);
  if (updated.estimatedTimeMin !== ESTIMATED_TIME_MIN) {
    recordFailure(failuresHere, `update aplicado con tiempo ${String(updated.estimatedTimeMin)}`);
  }

  let state = await target.services.stateOf(SERVICE_ID);
  if (state?.revision !== 2) {
    recordFailure(
      failuresHere,
      `tras update se esperaba revision 2, no ${String(state?.revision)}`,
    );
  }

  const latencies = [];
  let recognized = 0;
  const started = process.hrtime.bigint();

  for (let index = 0; index < iterations; index += 1) {
    const callStart = process.hrtime.bigint();
    try {
      const retried = await target.commands.update(SERVICE_ID, update, expectation);
      if (sameServiceContent(retried, updated)) {
        recognized += 1;
      } else {
        recordFailure(failuresHere, `reintento ${index}: devolvio otro contenido`);
      }
    } catch (error) {
      recordFailure(failuresHere, `reintento ${index}: rechazo ${errorCode(error)}`);
    }
    latencies.push(elapsedMsSince(callStart));
  }

  const elapsedMs = elapsedMsSince(started);
  state = await target.services.stateOf(SERVICE_ID);
  if (state?.revision !== 2) {
    recordFailure(failuresHere, `revision final esperada 2, observada ${String(state?.revision)}`);
  }

  return buildCase({
    name: "update aplicado y reintentado",
    latencies,
    elapsedMs,
    detail: `reconocidos=${recognized}/${iterations}, revision=${String(state?.revision)}`,
    failures: failuresHere,
  });
}

async function staleUpdate({ target, iterations }) {
  const failures = [];
  const latencies = [];
  const input = { name: UPDATE_NAME };
  const expectation = { expectedRevision: 1 };
  let stale = 0;
  const started = process.hrtime.bigint();

  for (let index = 0; index < iterations; index += 1) {
    const callStart = process.hrtime.bigint();
    try {
      await target.commands.update(SERVICE_ID, input, expectation);
      recordFailure(failures, `intento ${index}: acepto una revision vencida`);
    } catch (error) {
      if (errorCode(error) === "SERVICE_STALE") {
        stale += 1;
      } else {
        recordFailure(failures, `intento ${index}: codigo ${errorCode(error)}`);
      }
    }
    latencies.push(elapsedMsSince(callStart));
  }

  const elapsedMs = elapsedMsSince(started);
  const state = await target.services.stateOf(SERVICE_ID);
  if (state?.revision !== 2) {
    recordFailure(failures, `revision esperada 2, observada ${String(state?.revision)}`);
  }
  if (state?.service.name !== ORIGINAL_NAME) {
    recordFailure(failures, `el nombre cambio a ${String(state?.service.name)}`);
  }
  if (state?.service.estimatedTimeMin !== ESTIMATED_TIME_MIN) {
    recordFailure(failures, `el tiempo cambio a ${String(state?.service.estimatedTimeMin)}`);
  }

  return buildCase({
    name: "update con revision vencida y contenido distinto",
    latencies,
    elapsedMs,
    detail: `SERVICE_STALE=${stale}/${iterations}, revision=${String(state?.revision)}`,
    failures,
  });
}

export async function runIdempotency({ target, iterations, articleIds }) {
  const cases = [
    await idempotentCreate({ target, iterations, articleIds }),
    await conflictingCreate({ target, iterations, articleIds }),
    await retriedUpdate({ target, iterations }),
    await staleUpdate({ target, iterations }),
  ];

  return {
    cases,
    failures: cases.filter((item) => item.status === "FAIL").map((item) => item.detail),
    passed: cases.every((item) => item.status === "PASS"),
  };
}
