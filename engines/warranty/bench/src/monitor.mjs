// Muestreo periodico de espera por locks en PostgreSQL; no mide tiempo acumulado exacto.
export function createLockMonitor(pool, databaseName, intervalMs = 25) {
  let timer = null;
  let inFlight = null;
  let stats = emptyStats();

  function emptyStats() {
    return { samples: 0, lockWaitSamples: 0, maxWaitingSessions: 0, maxUngrantedLocks: 0 };
  }

  async function sample() {
    try {
      const { rows } = await pool.query(
        `select
           (select count(*)::int from pg_stat_activity
             where datname = $1 and pid <> pg_backend_pid()
               and wait_event_type = 'Lock') as waiting,
           (select count(*)::int from pg_locks l
              join pg_stat_activity a on a.pid = l.pid
             where not l.granted and a.datname = $1) as ungranted`,
        [databaseName],
      );
      const row = rows[0] ?? { waiting: 0, ungranted: 0 };
      const waiting = Number(row.waiting);
      const ungranted = Number(row.ungranted);
      stats.samples += 1;
      if (waiting > 0) stats.lockWaitSamples += 1;
      stats.maxWaitingSessions = Math.max(stats.maxWaitingSessions, waiting);
      stats.maxUngrantedLocks = Math.max(stats.maxUngrantedLocks, ungranted);
    } catch {
      // El pool administrativo puede cerrarse durante la parada; no altera la medicion.
    }
  }

  function tick() {
    if (inFlight !== null) return inFlight;
    inFlight = sample().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  return {
    start() {
      stats = emptyStats();
      if (timer !== null) clearInterval(timer);
      timer = setInterval(() => {
        if (inFlight === null) void tick();
      }, intervalMs);
      void tick();
    },
    async stop() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      if (inFlight !== null) await inFlight;
      return { ...stats };
    },
  };
}
