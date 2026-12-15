import { randomUUID } from "node:crypto";

import { RoleId } from "@pazos-dev/identity-core";
import {
  createSchema,
  migrateSchema,
  PgAuditWriter,
  PgCompanyPermissionRepository,
  PgCompanyRepository,
  PgCompanyUnitOfWork,
  PgCredentialRepository,
  PgDatabase,
  PgEffectivePermissionReader,
  PgIdempotencyStore,
  PgIdentityChallengeRepository,
  PgInvitationRepository,
  PgMaintenanceStore,
  PgMembershipExistenceReader,
  PgMembershipRepository,
  PgPendingInvitationReader,
  PgPermissionRepository,
  PgPermissionUnitOfWork,
  PgRoleRepository,
  PgSeatUsageQueries,
  PgSessionRepository,
  PgUserRepository,
  PgUserUnitOfWork,
} from "@pazos-dev/identity-postgres";
import { Client } from "pg";

import { PASSWORD } from "./catalog.mjs";
import { runLoad } from "./driver.mjs";
import { createBenchEngine } from "./engine.mjs";
import { environmentLine } from "./core-runner.mjs";
import {
  createPool,
  databaseSize,
  instrumentPool,
  postgresSettings,
  startLockMonitor,
  withDisposableDatabase,
} from "./pg.mjs";
import { megabytes, printHeader, printResources, printTable, summarize } from "./report.mjs";
import { buildSeedPlan } from "./seed-plan.mjs";
import { seedPg } from "./seed-pg.mjs";
import { createWorkload } from "./workload.mjs";

// El mismo composition root que documenta el README de identity-postgres, con el hasher/tokens que
// elige el modo (`postgres` usa dobles baratos; `full` usa los reales de identity-node).
function buildInstance({ pool, instanceIndex, plan, crypto, instrument }) {
  const database = new PgDatabase(pool);
  const { hasher, tokens } = crypto.make(instanceIndex);
  const ids = { newId: () => randomUUID() };
  const clock = { now: () => new Date() };
  const memberships = new PgMembershipRepository(database);

  const ports = {
    companies: new PgCompanyRepository(database),
    users: new PgUserRepository(database),
    credentials: new PgCredentialRepository(database),
    sessions: new PgSessionRepository(database),
    memberships,
    roles: new PgRoleRepository(database),
    permissions: new PgPermissionRepository(database),
    companyPermissions: new PgCompanyPermissionRepository(database),
    invitations: new PgInvitationRepository(database),
    challenges: new PgIdentityChallengeRepository(database),
    companyUnitOfWork: new PgCompanyUnitOfWork(database),
    userUnitOfWork: new PgUserUnitOfWork(database),
    permissionUnitOfWork: new PgPermissionUnitOfWork(database),
    seats: {
      async maxUsers() {
        return 100_000_000;
      },
    },
    seatUsage: new PgSeatUsageQueries(database),
    membershipExistence: new PgMembershipExistenceReader(database),
    pendingInvitations: new PgPendingInvitationReader(database),
    owners: {
      async ownerRoleId(companyId) {
        const { rows } = await database.query(
          `select id from role
            where company_id = $1 and is_system = true and name = 'Owner'`,
          [companyId.value],
        );

        if (rows.length !== 1) {
          throw new Error(`owner role not found for ${companyId.value}`);
        }

        return new RoleId(rows[0].id);
      },
    },
    maintenance: new PgMaintenanceStore(database),
    effectivePermissions: new PgEffectivePermissionReader(database),
    hasher,
    tokens,
    ids,
    clock,
    audit: new PgAuditWriter(database),
    idempotency: new PgIdempotencyStore(database),
  };

  const { engine, catalog } = createBenchEngine(ports);

  return {
    engine,
    ports,
    catalog,
    hasher,
    tokens,
    pool,
    measure: instrument.measure,
    workload: createWorkload({ engine, ports, plan, instanceIndex }),
  };
}

export async function runPgScenario({ mode, config, crypto }) {
  const plan = buildSeedPlan(config);

  await withDisposableDatabase(async ({ name, url }) => {
    const schemaClient = new Client({ connectionString: url });
    await schemaClient.connect();

    const pools = [];
    const instruments = [];
    const instances = [];
    let monitor;

    try {
      await createSchema(schemaClient);
      await migrateSchema(schemaClient);
      const settings = await postgresSettings(schemaClient);
      const poolMax = config.concurrency + 2;

      for (let instanceIndex = 0; instanceIndex < config.instances; instanceIndex += 1) {
        const pool = createPool(url, poolMax);
        const instrument = instrumentPool(pool);
        pools.push(pool);
        instruments.push(instrument);
        instances.push(buildInstance({ pool, instanceIndex, plan, crypto, instrument }));
      }

      await instances[0].engine.syncPermissions();
      const passwordHash = await instances[0].hasher.hash(PASSWORD);
      await seedPg(schemaClient, plan, { passwordHash, tokens: crypto.seedTokens });
      const baselineBytes = await databaseSize(schemaClient);
      await schemaClient.end();

      for (const instrument of instruments) {
        instrument.resetOutside();
      }

      monitor = await startLockMonitor(url, name);

      const durable = settings.fsync === "on" && settings.synchronousCommit !== "off";

      printHeader({
        mode,
        config,
        plan,
        base: `${name} en ${new URL(url).host} (descartable, se borra al terminar)`,
        environment: environmentLine([
          settings.version,
          `fsync=${settings.fsync}`,
          `synchronous_commit=${settings.synchronousCommit}`,
          durable ? "durable" : "NO DURABLE",
          crypto.label,
        ]),
      });

      const result = await runLoad({
        instances,
        operations: config.operations,
        concurrency: config.concurrency,
        durationSeconds: config.durationSeconds,
        iterations: config.iterations,
      });
      const afterBytes = await databaseSize(pools[0]);
      const lockState = monitor.state;
      await monitor.stop();
      monitor = undefined;

      const summary = summarize(result);
      const connections = pools.reduce((sum, pool) => sum + pool.totalCount, 0);
      const connectionMax = pools.reduce((sum, pool) => sum + (pool.options.max ?? 0), 0);
      const idle = pools.reduce((sum, pool) => sum + pool.idleCount, 0);
      const waiting = pools.reduce((sum, pool) => sum + pool.waitingCount, 0);
      const delta = afterBytes - baselineBytes;

      printTable(summary);
      printResources(result.resources, [
        `postgres: ${settings.version}  fsync=${settings.fsync}  ` +
          `synchronous_commit=${settings.synchronousCommit}  ` +
          `(${durable ? "durable por defecto" : "NO DURABLE: no usar como evidencia de produccion"})`,
        `criptografia: ${crypto.label}`,
        `conexiones: ${connections} abiertas de ${connectionMax} maximas ` +
          `(${idle} idle, ${waiting} esperando al terminar)`,
        `espera por bloqueos (muestreo cada 50 ms): ${lockState.samples} muestras, ` +
          `${lockState.samplesWithWait} con espera, max ${lockState.maxLocksWaiting} locks y ` +
          `${lockState.maxSessionsWaiting} sesiones esperando`,
        `almacenamiento: ${megabytes(baselineBytes)} sembrados -> ${megabytes(afterBytes)} ` +
          `(${delta >= 0 ? "+" : ""}${(delta / 1024).toFixed(1)} KB durante la carga)`,
      ]);
    } finally {
      if (monitor !== undefined) {
        await monitor.stop();
      }

      await schemaClient.end().catch(() => {});

      for (const pool of pools) {
        await pool.end().catch(() => {});
      }
    }
  });
}
