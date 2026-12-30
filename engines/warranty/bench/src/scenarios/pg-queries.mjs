import { GrantQueries } from "../../../packages/core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../../../packages/postgres/dist/index.js";

import { QUERY_AT_ISO } from "../support/fixtures.mjs";
import { measureCase } from "../support/case.mjs";
import { scopeFor, warmupCount, withCompanyTx } from "../support/pg-fixtures.mjs";
import { seedQueryDataset } from "../support/query-seed.mjs";

function querySpecs(queries, feed) {
  return [
    {
      name: "getCoverage",
      params: { query: "getCoverage", at: QUERY_AT_ISO },
      run: () => queries.getCoverage({ grantId: feed.sampleGrantId, at: QUERY_AT_ISO }),
      isEmpty: (value) => value === null || value === undefined,
    },
    {
      name: "listGrants",
      params: { query: "listGrants", counterpartyId: feed.targetParty },
      run: () => queries.listGrants({ counterpartyId: feed.targetParty }),
      isEmpty: (value) => !Array.isArray(value) || value.length === 0,
    },
    {
      name: "listCoverage",
      params: { query: "listCoverage", counterpartyId: feed.targetParty, at: QUERY_AT_ISO },
      run: () => queries.listCoverage({ counterpartyId: feed.targetParty, at: QUERY_AT_ISO }),
      isEmpty: (value) => !Array.isArray(value) || value.length === 0,
    },
    {
      name: "findGrantsByUnit",
      params: { query: "findGrantsByUnit", unitId: feed.unitId },
      run: () => queries.findGrantsByUnit(feed.unitId),
      isEmpty: (value) => !Array.isArray(value) || value.length === 0,
    },
    {
      name: "listExpiringGrants",
      params: {
        query: "listExpiringGrants",
        counterpartyId: feed.targetParty,
        from: "2026-12-01T00:00:00.000Z",
        to: "2027-02-01T00:00:00.000Z",
      },
      run: () =>
        queries.listExpiringGrants({
          counterpartyId: feed.targetParty,
          from: "2026-12-01T00:00:00.000Z",
          to: "2027-02-01T00:00:00.000Z",
          at: QUERY_AT_ISO,
        }),
      isEmpty: (value) => !Array.isArray(value) || value.length === 0,
    },
  ];
}

export const pgQueries = {
  name: "pg-queries",
  needsDb: true,
  description:
    "Consultas de cobertura y listados con GrantQueries interno (getCoverage, listGrants, " +
    "listCoverage, findGrantsByUnit y listExpiringGrants) con filtros selectivos sobre datasets " +
    "sinteticos de 10k/100k/1M grants; la fachada publica paginada se mide en pg-read-models.",
  async run({ options, runIndex, pool, monitor }) {
    const cases = [];
    const sanityFailures = [];
    for (const size of options.datasets) {
      const companyId = `bench-queries-r${String(runIndex + 1)}-s${String(size)}`;
      const scope = scopeFor(companyId);
      const feed = await seedQueryDataset({
        pool,
        companyId,
        size,
        seed: options.seed,
      });
      const counts = await withCompanyTx(pool, companyId, async (client) => {
        const { rows } = await client.query("select count(*)::int as count from warranty.grants");
        return rows[0];
      });
      if (counts.count !== size) {
        sanityFailures.push(
          `queries s${String(size)}: seeded ${String(counts.count)} != ${String(size)}`,
        );
      }
      const store = new PostgresWarrantyPolicyStore(pool, scope);
      const queries = new GrantQueries(store);
      const specs = querySpecs(queries, feed);
      for (const spec of specs) {
        const sample = await spec.run();
        if (spec.isEmpty(sample)) {
          sanityFailures.push(
            `queries s${String(size)}/${spec.name}: empty or missing filtered result`,
          );
        }
      }
      for (const concurrency of options.concurrencies) {
        const warmCount = warmupCount(options.warmups.query, concurrency);
        for (const spec of specs) {
          const warmupTasks = Array.from({ length: warmCount }, () => async () => {
            await spec.run();
          });
          const tasks = Array.from({ length: options.workloads.query }, () => async () => {
            await spec.run();
          });
          const raw = await measureCase({
            name: `dataset=${String(size)}/${spec.name}/concurrency=${String(concurrency)}`,
            params: {
              datasetSize: size,
              query: spec.name,
              concurrency,
              calls: options.workloads.query,
              pagination: "GrantQueries interno (fachada paginada en pg-read-models)",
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
    return { cases, sanityFailures };
  },
};
