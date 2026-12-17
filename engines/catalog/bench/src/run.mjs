// Orquestador del bench: recorre los targets pedidos, corre los tres escenarios
// y junta los asserts fallidos para que el entrypoint salga con codigo 1.
import { DEFAULT_CONCURRENCY_ITERATIONS, DEFAULT_IDEMPOTENCY_ITERATIONS } from "./args.mjs";
import { runConcurrency } from "./concurrency.mjs";
import { BENCH_COMPANY, seedBaseCatalog } from "./dataset.mjs";
import { runIdempotency } from "./idempotency.mjs";
import { runLoad } from "./load.mjs";
import {
  formatCount,
  formatRate,
  formatSeconds,
  printCases,
  printFailureList,
  printLoadTable,
} from "./report.mjs";
import { createMemoryTarget, createPostgresTarget } from "./targets.mjs";

const BASE_ARTICLES = 12;

function printBenchHeader(options) {
  const iterations =
    options.iterations ??
    `${DEFAULT_IDEMPOTENCY_ITERATIONS} (idem) / ${DEFAULT_CONCURRENCY_ITERATIONS} (conc)`;

  const company = options.company ?? BENCH_COMPANY;
  console.log(
    `catalog bench - target: ${options.target}  company: ${company}  seed: ${options.seed}  ` +
      `rows: ${formatCount(options.rows)}  iterations: ${iterations}  ` +
      `concurrency: ${options.concurrency}  duration: ${options.duration} s`,
  );
  console.log("");
}

function printTargetHeader(kind, target) {
  const suffix = kind === "postgres" ? ` (catalogo ${target.catalogName})` : "";
  console.log(`=== target: ${kind}${suffix} ===`);
  console.log("");
}

function printLoadResult(load, concurrency) {
  const count = load.finalCount;

  console.log("carga");
  console.log("");
  console.log(
    `siembra: ${formatCount(load.rows)} servicios en ${formatSeconds(load.seeding.elapsedMs)} ` +
      `(${formatRate(load.seeding.opsPerSecond)} ops/s)`,
  );
  console.log(
    `carga: ${formatSeconds(load.elapsedMs)}  concurrencia: ${concurrency}  ` +
      "mezcla: search, offeredTo, resolveFor, create, update, retryStale, delete",
  );
  console.log("");
  printLoadTable(load.table, load.total);
  console.log("");

  for (const line of load.errorLines) {
    console.log(`  errores ${line}`);
  }
  if (load.errorLines.length > 0) {
    console.log("");
  }

  console.log(
    `conteos: antes=${formatCount(count.before)} sembrados=${formatCount(load.rows)} ` +
      `trabajadores=${concurrency} limpiados=${formatCount(count.cleaned)} ` +
      `final=${formatCount(count.after)} esperado=${formatCount(count.expected)}`,
  );
  console.log("");
}

async function runTarget(kind, options, failures) {
  let target = null;

  try {
    target =
      kind === "memory"
        ? createMemoryTarget({ companyId: options.company })
        : await createPostgresTarget({
            poolSize: options.concurrency + 4,
            companyId: options.company,
          });

    printTargetHeader(kind, target);
    const base = await seedBaseCatalog(target, { articlesCount: BASE_ARTICLES });
    const articleIds = base.articleIds;

    const idempotency = await runIdempotency({
      target,
      iterations: options.iterations ?? DEFAULT_IDEMPOTENCY_ITERATIONS,
      articleIds,
    });
    printCases("idempotencia", idempotency.cases);

    const concurrency = await runConcurrency({
      target,
      concurrency: options.concurrency,
      iterations: options.iterations ?? DEFAULT_CONCURRENCY_ITERATIONS,
      articleIds,
    });
    printCases("concurrencia", concurrency.cases);

    const load = await runLoad({
      target,
      rows: options.rows,
      concurrency: options.concurrency,
      durationSeconds: options.duration,
      seed: options.seed,
      articleIds,
    });
    printLoadResult(load, options.concurrency);

    const blockFailures = [
      ...idempotency.failures.map((failure) => `idempotencia: ${failure}`),
      ...concurrency.failures.map((failure) => `concurrencia: ${failure}`),
      ...load.failures.map((failure) => `carga: ${failure}`),
    ];

    if (blockFailures.length > 0) {
      console.log(`asserts ${kind}: FAIL (${blockFailures.length})`);
      printFailureList(blockFailures);
    } else {
      console.log(`asserts ${kind}: PASS`);
      console.log("");
    }

    for (const failure of blockFailures) {
      failures.push(`${kind}: ${failure}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`target ${kind}: ${message}`);
    if (error instanceof Error && error.cause instanceof Error) {
      console.error(`  causa: ${error.cause.message}`);
    }
    failures.push(`${kind}: ${message}`);
  } finally {
    if (target !== null) {
      try {
        await target.close();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`${kind}: close: ${message}`);
      }
    }
  }
}

export async function runBench(options) {
  const failures = [];
  const kinds = options.target === "both" ? ["memory", "postgres"] : [options.target];

  printBenchHeader(options);

  for (const kind of kinds) {
    await runTarget(kind, options, failures);
  }

  if (failures.length > 0) {
    console.log(`resultado: FAIL (${failures.length} fallos)`);
  } else {
    console.log("resultado: PASS");
  }

  return { failures };
}
