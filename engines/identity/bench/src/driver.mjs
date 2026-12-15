// El driver de carga: `concurrency` trabajadores por instancia, cada uno esperando su llamada antes
// de pedir la siguiente, rotando por la lista de operaciones armada con los pesos. Termina con la
// primera de las dos cotas: duracion o total de llamadas. El indice que recibe cada operacion es
// unico por operacion en toda la corrida (`opIndex`), asi dos instancias o trabajadores no pisan el
// mismo objetivo de un solo uso.

const WARMUP_OPERATIONS = ["validate-session", "effective-permissions", "seat-calculation"];

export function percentile(sorted, fraction) {
  if (sorted.length === 0) {
    return 0;
  }

  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

export async function runLoad({ instances, operations, concurrency, durationSeconds, iterations }) {
  const schedule = [];

  for (const operation of operations) {
    for (let slot = 0; slot < operation.weight; slot += 1) {
      schedule.push(operation);
    }
  }

  const stats = new Map(
    operations.map((operation) => [
      operation.name,
      {
        name: operation.name,
        weight: operation.weight,
        total: 0,
        errors: 0,
        firstError: null,
        latencies: [],
        queries: 0,
      },
    ]),
  );

  await warmup(instances, operations);

  const cpuBefore = process.cpuUsage();
  const rssBefore = process.memoryUsage().rss;
  const started = process.hrtime.bigint();
  const limit = BigInt(Math.round(durationSeconds * 1_000_000_000));
  let issued = 0;

  const worker = async (instance) => {
    for (;;) {
      if (iterations > 0 && issued >= iterations) {
        return;
      }

      if (durationSeconds > 0 && process.hrtime.bigint() - started >= limit) {
        return;
      }

      // Sin `await` entre la condicion y el incremento: dos trabajadores no se llevan el mismo
      // numero de llamada.
      const index = issued;
      issued += 1;
      const operation = schedule[index % schedule.length];
      const stat = stats.get(operation.name);
      const opIndex = stat.total;
      stat.total += 1;
      const entry = process.hrtime.bigint();

      try {
        if (instance.measure === undefined) {
          await instance.workload.operations[operation.name](opIndex);
        } else {
          const measured = await instance.measure(() =>
            instance.workload.operations[operation.name](opIndex),
          );

          if (typeof measured.queries === "number") {
            stat.queries += measured.queries;
          }
        }
      } catch (error) {
        stat.errors += 1;

        if (stat.firstError === null) {
          stat.firstError = error instanceof Error ? error.message : String(error);
        }
      } finally {
        stat.latencies.push(Number(process.hrtime.bigint() - entry) / 1e6);
      }
    }
  };

  const workers = instances.flatMap((instance) =>
    Array.from({ length: concurrency }, () => worker(instance)),
  );
  await Promise.all(workers);

  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  const cpuAfter = process.cpuUsage(cpuBefore);
  const rssAfter = process.memoryUsage().rss;
  const maxRssBytes = process.resourceUsage().maxRSS * 1024;
  const cpuUserMs = cpuAfter.user / 1000;
  const cpuSystemMs = cpuAfter.system / 1000;

  return {
    elapsedMs,
    stats: [...stats.values()],
    resources: {
      cpuUserMs,
      cpuSystemMs,
      cpuPercent: ((cpuUserMs + cpuSystemMs) / elapsedMs) * 100,
      rssBeforeBytes: rssBefore,
      rssAfterBytes: rssAfter,
      maxRssBytes,
    },
  };
}

async function warmup(instances, operations) {
  const requested = operations
    .map((operation) => operation.name)
    .filter((name) => WARMUP_OPERATIONS.includes(name));

  for (const instance of instances) {
    for (const name of requested) {
      try {
        await instance.workload.operations[name](0);
      } catch (error) {
        throw new Error(`el calentamiento de ${name} fallo: ${error.message}`, { cause: error });
      }
    }
  }
}
