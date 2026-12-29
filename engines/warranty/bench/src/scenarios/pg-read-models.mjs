import { createWarrantyEngine } from "../../../packages/core/dist/index.js";
import { PostgresWarrantyPolicyStore } from "../../../packages/postgres/dist/index.js";

import { FIXED_CLOCK, QUERY_AT_ISO, createIds } from "../support/fixtures.mjs";
import { measureCase } from "../support/case.mjs";
import {
  createPolicyWithSnapshots,
  scopeFor,
  warmupCount,
  withCompanyTx,
} from "../support/pg-fixtures.mjs";
import { seedQueryDataset } from "../support/query-seed.mjs";

const EXPLAIN_LIMIT = 100000;
const EXPIRING_FROM = "2026-12-01T00:00:00.000Z";
const EXPIRING_TO = "2027-02-01T00:00:00.000Z";

function createCapturePool(pool) {
  let recording = false;
  const captured = [];
  const wrappedPool = {
    async connect() {
      const client = await pool.connect();
      return {
        query(...args) {
          if (recording) {
            const first = args[0];
            const text = typeof first === "string" ? first : first?.text;
            const values =
              typeof first === "string"
                ? Array.isArray(args[1])
                  ? args[1]
                  : []
                : Array.isArray(first?.values)
                  ? first.values
                  : [];
            if (typeof text === "string") captured.push({ text, values });
          }
          return client.query(...args);
        },
        release(...args) {
          return client.release(...args);
        },
      };
    },
  };
  return {
    pool: wrappedPool,
    start() {
      captured.length = 0;
      recording = true;
    },
    stop() {
      recording = false;
      return [...captured];
    },
  };
}

function summarizeSql(text) {
  return text.replace(/\s+/g, " ").trim().slice(0, 240);
}

function formatPlanLines(node, depth = 0, lines = []) {
  if (node === undefined || node === null) return lines;
  const relation = node["Relation Name"]
    ? ` on ${node["Relation Name"]}${node["Alias"] ? ` ${node["Alias"]}` : ""}`
    : "";
  const index = node["Index Name"] ? ` using ${node["Index Name"]}` : "";
  const rows =
    node["Actual Rows"] === undefined
      ? `planRows=${String(node["Plan Rows"] ?? "?")}`
      : `rows=${String(node["Actual Rows"])} (plan ${String(node["Plan Rows"] ?? "?")})`;
  const timing =
    node["Actual Total Time"] === undefined
      ? ""
      : ` time=${Number(node["Actual Total Time"]).toFixed(3)}ms`;
  const buffers =
    node["Shared Hit Blocks"] === undefined
      ? ""
      : ` buffers hit/read=${String(node["Shared Hit Blocks"])}/${String(node["Shared Read Blocks"] ?? 0)}`;
  lines.push(
    `${"  ".repeat(depth)}${node["Node Type"]}${relation}${index} ${rows}${timing}${buffers}`,
  );
  for (const child of node.Plans ?? []) {
    formatPlanLines(child, depth + 1, lines);
  }
  return lines;
}

async function explainQuery(pool, companyId, label, datasetSize, query) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.company_id', $1, true)", [companyId]);
    const result = await client.query(
      `explain (analyze, buffers, format json) ${query.text}`,
      query.values,
    );
    await client.query("rollback");
    const raw = result.rows[0]?.["QUERY PLAN"];
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    const root = Array.isArray(parsed) ? parsed[0] : parsed;
    const plan = root?.Plan;
    return {
      label,
      datasetSize,
      planningTimeMs: root?.["Planning Time"] ?? null,
      executionTimeMs: root?.["Execution Time"] ?? null,
      topNode: plan?.["Node Type"] ?? "unknown",
      planLines: formatPlanLines(plan),
      sqlSummary: summarizeSql(query.text),
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function captureExplainSample({ pool, capture, companyId, label, datasetSize, run, pick }) {
  capture.start();
  let queries;
  try {
    await run();
  } finally {
    queries = capture.stop();
  }
  const query = pick(queries);
  if (query === undefined) {
    throw new Error(
      `explain capture ${label} at size ${String(datasetSize)}: no matching SQL captured`,
    );
  }
  return explainQuery(pool, companyId, label, datasetSize, query);
}

function pickSql(queries, includes, fallback = false) {
  const matches = queries.filter((query) =>
    typeof query.text === "string" ? query.text.includes(includes) : false,
  );
  if (matches.length === 0) return fallback ? queries[queries.length - 1] : undefined;
  return matches[0];
}

async function seedReadModelClaims(pool, companyId, grantsSize, claimsCount) {
  await withCompanyTx(pool, companyId, async (client) => {
    await client.query(
      `with src as (
         select i,
                case i % 5
                  when 0 then 'open'
                  when 1 then 'inReview'
                  when 2 then 'approved'
                  when 3 then 'rejected'
                  else 'resolved'
                end as status
           from generate_series(0, $3::int - 1) as i
       )
       insert into warranty.claims (
         company_id, id, grant_id, counterparty_id, quantity, description, status,
         actor_id, opened_at, closed_at, version
       )
       select $1,
              'rc-' || lpad(i::text, 7, '0'),
              'q-' || lpad((i % $2::int)::text, 7, '0'),
              'party-' || ((i % 5000)::text),
              '1',
              'bench claim ' || i::text,
              status,
              'bench-seed',
              '2026-03-01T00:00:00.000Z'::timestamptz,
              case when status in ('rejected', 'resolved')
                   then '2026-03-02T00:00:00.000Z'::timestamptz
                   else null end,
              1
         from src`,
      [companyId, grantsSize, claimsCount],
    );
  });
}

async function seedPolicies(store, engine, prefix) {
  const specs = [
    {
      id: `${prefix}-general`,
      direction: "issued",
      assignment: { sellableId: "sellable-1" },
    },
    {
      id: `${prefix}-counterparty`,
      direction: "issued",
      assignment: { sellableId: "sellable-1", counterpartyId: "party-7" },
    },
    {
      id: `${prefix}-received`,
      direction: "received",
      assignment: { sellableId: "sellable-1" },
    },
  ];
  for (const spec of specs) {
    await createPolicyWithSnapshots(store, {
      id: spec.id,
      direction: spec.direction,
      startsOn: "delivery",
      trackingModes: ["quantity"],
    });
    await engine.assignments.assignPolicy({
      id: `${spec.id}-assignment`,
      policyId: spec.id,
      ...spec.assignment,
    });
  }
  return specs.map((spec) => spec.id);
}

async function cursorPair(fetchPage) {
  const first = await fetchPage(undefined);
  if (first.nextCursor === undefined) {
    return { pages: 1, items: first.items.length, first, second: null };
  }
  const second = await fetchPage(first.nextCursor);
  return { pages: 2, items: first.items.length + second.items.length, first, second };
}

function buildSpecs(engine) {
  return [
    {
      name: "getApplicablePolicies-cursor",
      params: { query: "getApplicablePolicies", pagination: "cursor-opaco-v1", total: true },
      async run() {
        const first = await engine.policies.getApplicablePolicies({
          direction: "issued",
          sellableId: "sellable-1",
          counterpartyId: "party-7",
          page: { limit: 1, total: true },
        });
        if (first.total !== 2) {
          throw new Error(`getApplicablePolicies total ${String(first.total)} != 2`);
        }
        const items = [...first.items];
        let cursor = first.nextCursor;
        let pages = 1;
        while (cursor !== undefined) {
          const page = await engine.policies.getApplicablePolicies({
            direction: "issued",
            sellableId: "sellable-1",
            counterpartyId: "party-7",
            page: { limit: 1, cursor },
          });
          items.push(...page.items);
          pages += 1;
          cursor = page.nextCursor;
          if (pages > 10) throw new Error("getApplicablePolicies cursor did not terminate");
        }
        if (items.length !== 2) {
          throw new Error(`getApplicablePolicies items ${String(items.length)} != 2`);
        }
        return { pages, items: items.length };
      },
      validate: (value) => value.pages === 2 && value.items === 2,
    },
    {
      name: "listGrants-cursor",
      params: { query: "listGrants", pagination: "cursor-opaco-v1", filter: "direction=issued" },
      async run() {
        const result = await cursorPair((cursor) =>
          engine.grants.listGrants({
            direction: "issued",
            page: { limit: 20, ...(cursor !== undefined ? { cursor } : {}) },
          }),
        );
        if (result.first.nextCursor === undefined) {
          throw new Error("listGrants first page did not issue nextCursor");
        }
        if (result.second !== null) {
          const seen = new Set(result.first.items.map((item) => item.id));
          for (const item of result.second.items) {
            if (seen.has(item.id)) {
              throw new Error(`listGrants cursor repeated id ${item.id}`);
            }
          }
        }
        return { pages: result.pages, items: result.items };
      },
      validate: (value) => value.pages === 2 && value.items > 0,
    },
    {
      name: "listGrants-status-at-total",
      params: {
        query: "listGrants",
        filter: "counterpartyId=party-1,status=active,at",
        total: true,
      },
      async run() {
        const page = await engine.grants.listGrants({
          direction: "issued",
          counterpartyId: "party-1",
          status: "active",
          at: QUERY_AT_ISO,
          page: { limit: 20, total: true },
        });
        if (typeof page.total !== "number" || page.total < page.items.length) {
          throw new Error("listGrants status/at total mismatch");
        }
        return { total: page.total, items: page.items.length };
      },
      validate: (value) => value.total > 0,
    },
    {
      name: "listCoverage-status-total",
      params: {
        query: "listCoverage",
        filter: "counterpartyId=party-1,status=active,at",
        total: true,
      },
      async run() {
        const page = await engine.grants.listCoverage({
          direction: "issued",
          counterpartyId: "party-1",
          status: "active",
          at: QUERY_AT_ISO,
          page: { limit: 10, total: true },
        });
        if (typeof page.total !== "number" || page.total < page.items.length) {
          throw new Error("listCoverage status total mismatch");
        }
        return { total: page.total, items: page.items.length };
      },
      validate: (value) => value.total > 0,
    },
    {
      name: "listExpiringGrants-at-total",
      params: {
        query: "listExpiringGrants",
        filter: "counterpartyId=party-1,from,to,at",
        total: true,
      },
      async run() {
        const page = await engine.grants.listExpiringGrants({
          counterpartyId: "party-1",
          from: EXPIRING_FROM,
          to: EXPIRING_TO,
          at: QUERY_AT_ISO,
          page: { limit: 10, total: true },
        });
        if (typeof page.total !== "number" || page.total < page.items.length) {
          throw new Error("listExpiringGrants total mismatch");
        }
        for (const item of page.items) {
          if (item.endsAt === undefined) {
            throw new Error("listExpiringGrants item without endsAt");
          }
          if (item.endsAt < EXPIRING_FROM || item.endsAt > EXPIRING_TO) {
            throw new Error(`listExpiringGrants item endsAt out of window: ${item.endsAt}`);
          }
        }
        return { total: page.total, items: page.items.length };
      },
      validate: (value) => value.total > 0,
    },
    {
      name: "listClaims-cursor",
      params: { query: "listClaims", pagination: "cursor-opaco-v1", filter: "status=open" },
      async run() {
        const result = await cursorPair((cursor) =>
          engine.claims.listClaims({
            status: "open",
            page: { limit: 50, ...(cursor !== undefined ? { cursor } : {}) },
          }),
        );
        if (result.first.nextCursor === undefined) {
          throw new Error("listClaims first page did not issue nextCursor");
        }
        if (result.second !== null) {
          const seen = new Set(result.first.items.map((item) => item.id));
          for (const item of result.second.items) {
            if (seen.has(item.id)) {
              throw new Error(`listClaims cursor repeated id ${item.id}`);
            }
          }
        }
        return { pages: result.pages, items: result.items };
      },
      validate: (value) => value.pages === 2 && value.items > 0,
    },
  ];
}

export const pgReadModels = {
  name: "pg-read-models",
  needsDb: true,
  description:
    "Fachada publica y read models paginados (cursor opaco, total opt-in, filtros status/at, " +
    "listExpiringGrants con at obligatorio, listClaims y politicas aplicables) sobre PostgreSQL " +
    "real con datasets 10k/100k/1M y captura EXPLAIN ANALYZE de SQL representativo.",
  async run({ options, runIndex, pool, monitor, database }) {
    const cases = [];
    const sanityFailures = [];
    const explainSamples = [];
    const claimCap = EXPLAIN_LIMIT;
    for (const size of options.datasets) {
      const companyId = `bench-read-models-r${String(runIndex + 1)}-s${String(size)}`;
      const scope = scopeFor(companyId);
      await seedQueryDataset({
        pool,
        companyId,
        size,
        seed: options.seed,
      });
      const claimsCount = Math.min(size, claimCap);
      await seedReadModelClaims(pool, companyId, size, claimsCount);
      if (database !== undefined && database !== null && database.adminPool !== undefined) {
        await database.adminPool.query("analyze warranty.grants");
        await database.adminPool.query("analyze warranty.claims");
      }

      const store = new PostgresWarrantyPolicyStore(pool, scope);
      const engine = createWarrantyEngine({
        store,
        clock: FIXED_CLOCK,
        idGenerator: createIds(`rm-${String(size)}`),
      });
      const policyPrefix = `bench-rm-${String(size)}`;
      const policyIds = await seedPolicies(store, engine, policyPrefix);

      const counts = await withCompanyTx(pool, companyId, async (client) => {
        const { rows } = await client.query(
          `select
             (select count(*)::int from warranty.grants) as grants,
             (select count(*)::int from warranty.claims) as claims,
             (select count(*)::int from warranty.policies) as policies`,
        );
        return rows[0];
      });
      if (counts.grants !== size) {
        sanityFailures.push(
          `read-models s${String(size)}: seeded grants ${String(counts.grants)} != ${String(size)}`,
        );
      }
      if (counts.claims !== claimsCount) {
        sanityFailures.push(
          `read-models s${String(size)}: seeded claims ${String(counts.claims)} != ${String(claimsCount)}`,
        );
      }
      if (counts.policies !== policyIds.length) {
        sanityFailures.push(
          `read-models s${String(size)}: seeded policies ${String(counts.policies)} != ${String(policyIds.length)}`,
        );
      }

      // listExpiringGrants exige `at` explicito; se valida una vez por dataset sin escribir estado.
      const missingAt = await engine.grants
        .listExpiringGrants({ from: EXPIRING_FROM, to: EXPIRING_TO, counterpartyId: "party-1" })
        .then(
          () => null,
          (error) => error,
        );
      if (missingAt === null || missingAt.name !== "InvalidGrantQueryError") {
        sanityFailures.push(
          `read-models s${String(size)}: listExpiringGrants without at did not reject`,
        );
      }

      const specs = buildSpecs(engine);
      for (const spec of specs) {
        const sample = await spec.run();
        if (!spec.validate(sample)) {
          sanityFailures.push(
            `read-models s${String(size)}/${spec.name}: invalid sample ${JSON.stringify(sample)}`,
          );
        }
      }

      // Captura EXPLAIN ANALYZE una vez por dataset con SQL realmente emitido por la fachada.
      const capture = createCapturePool(pool);
      const wrappedStore = new PostgresWarrantyPolicyStore(capture.pool, scope);
      const wrappedEngine = createWarrantyEngine({
        store: wrappedStore,
        clock: FIXED_CLOCK,
        idGenerator: createIds(`rm-explain-${String(size)}`),
      });
      explainSamples.push(
        await captureExplainSample({
          pool,
          capture,
          companyId,
          label: "applicable-policies",
          datasetSize: size,
          run: () =>
            wrappedEngine.policies.getApplicablePolicies({
              direction: "issued",
              sellableId: "sellable-1",
              counterpartyId: "party-7",
              page: { limit: 50, total: true },
            }),
          pick: (queries) => pickSql(queries, "with matched as"),
        }),
      );
      explainSamples.push(
        await captureExplainSample({
          pool,
          capture,
          companyId,
          label: "grants-search-order",
          datasetSize: size,
          run: () =>
            wrappedEngine.grants.listGrants({
              counterpartyId: "party-1",
              page: { limit: 20 },
            }),
          pick: (queries) => pickSql(queries, "from warranty.grants g"),
        }),
      );
      explainSamples.push(
        await captureExplainSample({
          pool,
          capture,
          companyId,
          label: "coverage-status-chunk-scan",
          datasetSize: size,
          run: () =>
            wrappedEngine.grants.listCoverage({
              at: QUERY_AT_ISO,
              status: "active",
              page: { limit: 20 },
            }),
          pick: (queries) => pickSql(queries, "from warranty.grants g"),
        }),
      );
      explainSamples.push(
        await captureExplainSample({
          pool,
          capture,
          companyId,
          label: "expiring-chunk-scan",
          datasetSize: size,
          run: () =>
            wrappedEngine.grants.listExpiringGrants({
              from: EXPIRING_FROM,
              to: EXPIRING_TO,
              at: QUERY_AT_ISO,
              page: { limit: 20 },
            }),
          pick: (queries) => pickSql(queries, "from warranty.grants g"),
        }),
      );
      explainSamples.push(
        await captureExplainSample({
          pool,
          capture,
          companyId,
          label: "claims-cursor",
          datasetSize: size,
          run: () => wrappedEngine.claims.listClaims({ status: "open", page: { limit: 50 } }),
          pick: (queries) => pickSql(queries, "from warranty.claims c"),
        }),
      );
      for (const concurrency of options.concurrencies) {
        const warmCount = warmupCount(options.warmups.readModels, concurrency);
        for (const spec of specs) {
          const warmupTasks = Array.from({ length: warmCount }, () => async () => {
            await spec.run();
          });
          const tasks = Array.from({ length: options.workloads.readModels }, () => async () => {
            await spec.run();
          });
          const raw = await measureCase({
            name: `dataset=${String(size)}/${spec.name}/concurrency=${String(concurrency)}`,
            params: {
              datasetSize: size,
              ...spec.params,
              concurrency,
              calls: options.workloads.readModels,
            },
            concurrency,
            monitor,
            tasks,
            warmupTasks,
          });
          cases.push(raw);
        }
      }
    }
    return { cases, sanityFailures, explainSamples };
  },
};
