// Latencias exactas, filas escritas (pg_stat) y WAL (LSN y pg_walinspect) de un caso.
const CHILD_TABLES = [
  "order_items",
  "order_outputs",
  "order_lines",
  "order_closures",
  "order_handovers",
  "order_reentries",
  "order_deadline_changes",
];

export function percentile(values, quantile) {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(quantile * sorted.length) - 1)];
}

export function latencies(samples, elapsedMs) {
  return {
    p50: percentile(samples, 0.5),
    p95: percentile(samples, 0.95),
    p99: percentile(samples, 0.99),
    opsPerSecond: samples.length / (elapsedMs / 1000),
  };
}

const elapsedSince = (started) => Number(process.hrtime.bigint() - started) / 1e6;

export async function timed(work) {
  const started = process.hrtime.bigint();
  const value = await work();
  return { value, ms: elapsedSince(started) };
}

async function rowCounters(admin) {
  const { rows } = await admin.query(
    `select relname as table, n_tup_ins + n_tup_upd + n_tup_del as written
       from pg_stat_user_tables where schemaname = 'workorder'`,
  );
  return new Map(rows.map((row) => [row.table, Number(row.written)]));
}

/** Bytes de registros WAL por tabla, sumando sus indices y TOAST. */
async function walByTable(admin, from, to) {
  const { rows } = await admin.query(
    `with record as (
       select distinct on (start_lsn) start_lsn, record_length, reltablespace, relfilenode
         from pg_get_wal_block_info($1, $2, false)
        where reldatabase = (select oid from pg_database where datname = current_database())
        order by start_lsn, block_id
     ), relation as (
       select pg_filenode_relation(reltablespace, relfilenode) as oid, record_length from record
     )
     select coalesce(owner.relname, heap.relname, '') as table, sum(record_length) as bytes
       from relation r
       left join pg_index i on i.indexrelid = r.oid
       left join pg_class heap on heap.oid = coalesce(i.indrelid, r.oid)
       left join pg_class owner on owner.reltoastrelid = heap.oid
      group by 1`,
    [from, to],
  );
  return new Map(rows.map((row) => [row.table, Number(row.bytes)]));
}

const lsn = async (admin) =>
  (await admin.query("select pg_current_wal_insert_lsn()::text as lsn")).rows[0].lsn;

/**
 * Ejecuta `operation(i)` en serie: `warmup` llamadas sin medir y `samples` medidas. `app` debe tener
 * una sola conexion para que sus estadisticas queden publicadas antes de leerlas.
 */
export async function measureCase({ admin, app, probe }, { samples, warmup, operation }) {
  for (let index = 0; index < warmup; index += 1) await operation(index);
  const flush = () => app.query("select pg_stat_force_next_flush()");
  await flush();
  await admin.query("checkpoint");
  const rowsBefore = await rowCounters(admin);
  const from = await lsn(admin);
  probe.reset();
  const durations = [];
  const started = process.hrtime.bigint();
  for (let index = 0; index < samples; index += 1) {
    durations.push((await timed(() => operation(warmup + index))).ms);
  }
  const elapsedMs = elapsedSince(started);
  const to = await lsn(admin);
  await flush();
  const rowsAfter = await rowCounters(admin);
  const total = durations.reduce((sum, ms) => sum + ms, 0);
  const written = (tables) =>
    tables.reduce((sum, table) => sum + rowsAfter.get(table) - rowsBefore.get(table), 0) / samples;
  const { rows } = await admin.query("select pg_wal_lsn_diff($1, $2) as bytes", [to, from]);
  // pg_walinspect solo lee WAL ya volcado a disco; este checkpoint queda despues de `to`.
  await admin.query("checkpoint");
  const bytes = Number(rows[0].bytes);
  const wal = bytes > 0 ? await walByTable(admin, from, to) : new Map();
  const walOf = (tables) => tables.reduce((sum, table) => sum + (wal.get(table) ?? 0), 0) / samples;
  return {
    ...latencies(durations, elapsedMs),
    rows: written([...rowsAfter.keys()]),
    childRows: written(CHILD_TABLES),
    walBytes: bytes / samples,
    walChildBytes: walOf(CHILD_TABLES),
    walIdempotencyBytes: walOf(["idempotency_keys"]),
    // Medias: el tiempo de SQL se acumula sobre todas las llamadas, no es el de la operacion mediana.
    meanMs: total / samples,
    childUpsertMs: probe.totals.childUpsert / samples,
    // Porcentaje acumulado: tiempo de SQL sobre el tiempo total de las operaciones medidas.
    childUpsertShare: (100 * probe.totals.childUpsert) / total,
    orderReadShare: (100 * probe.totals.orderRead) / total,
    idempotencyShare: (100 * probe.totals.idempotency) / total,
    commitShare: (100 * probe.totals.commit) / total,
    otherSqlShare: (100 * probe.totals.otherSql) / total,
  };
}
