import { cpus, totalmem } from "node:os";

import { runLoad } from "./driver.mjs";
import { createBenchEngine } from "./engine.mjs";
import { createClock, createFastHasher, createFastTokens, createIds } from "./fakes.mjs";
import { createMemoryBackend } from "./memory.mjs";
import { printHeader, printResources, printTable, summarize } from "./report.mjs";
import { buildSeedPlan } from "./seed-plan.mjs";
import { seedMemory } from "./seed-memory.mjs";
import { createWorkload } from "./workload.mjs";

export function environmentLine(extra = []) {
  const cpu = cpus()[0];

  return [
    `node ${process.version}`,
    `${cpu?.model ?? "cpu desconocido"} x${cpus().length}`,
    `${(totalmem() / 1024 ** 3).toFixed(1)} GB RAM`,
    ...extra,
  ];
}

export async function runCoreScenario(config) {
  const plan = buildSeedPlan(config);
  const instances = [];

  for (let instanceIndex = 0; instanceIndex < config.instances; instanceIndex += 1) {
    const tokens = createFastTokens(`core-${instanceIndex}`);
    const hasher = createFastHasher();
    const clock = createClock();
    const ids = createIds();
    const backend = createMemoryBackend({ tokens, hasher, clock, ids });
    const { engine } = createBenchEngine(backend.ports);

    await engine.syncPermissions();
    await seedMemory(backend.ports, plan);

    instances.push({
      workload: createWorkload({ engine, ports: backend.ports, plan, instanceIndex }),
    });
  }

  printHeader({
    mode: "core (puertos funcionales en memoria, hasher y tokens baratos)",
    config,
    plan,
    base: `memoria del proceso (${config.instances} instancia(s) independiente(s))`,
    environment: environmentLine(),
  });

  const result = await runLoad({
    instances,
    operations: config.operations,
    concurrency: config.concurrency,
    durationSeconds: config.durationSeconds,
    iterations: config.iterations,
  });
  const summary = summarize(result);

  printTable(summary);
  printResources(result.resources, [
    "postgres: no aplica en core",
    "conexiones: no aplica en core",
    "espera por bloqueos: no aplica en core (cola en proceso por clave, sin medicion de espera)",
    "almacenamiento: memoria del proceso, sin crecimiento persistente medido",
  ]);
}
