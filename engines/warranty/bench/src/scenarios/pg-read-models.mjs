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
import {
  expectedGrantHistoryCounts,
  narrowExpiringWindowCount,
  seedQueryDataset,
} from "../support/query-seed.mjs";

const EXPLAIN_LIMIT = 100000;
const EXPIRING_FROM = "2026-12-01T00:00:00.000Z";
const EXPIRING_TO = "2027-02-01T00:00:00.000Z";
const NARROW_EXPIRING_FROM = "2026-09-15T00:00:00.000Z";
const NARROW_EXPIRING_TO = "2026-09-16T00:00:00.000Z";
const DEEP_PAGE_LIMIT = 100;
const DEEP_MAX_START_PAGES = 200;
const DEEP_TRAVERSAL_PAGES = 10;
const WORST_CASE_CALL_CAP = 4;

function countWithRemainder(size, modulus, remainder) {
  if (size <= remainder) return 0;
  return Math.floor((size - 1 - remainder) / modulus) + 1;
}

function expectedClaimHistoryCounts(claimsCount) {
  const reservedActive = countWithRemainder(claimsCount, 100, 2);
  const reservedConsumed = countWithRemainder(claimsCount, 100, 4);
  const terminated = countWithRemainder(claimsCount, 100, 14);
  const replaced = countWithRemainder(claimsCount, 100, 19);
  return {
    resolutionRevisions: reservedActive + reservedConsumed + terminated + replaced,
    reservations: reservedActive + reservedConsumed,
    executions: reservedConsumed + terminated + replaced,
  };
}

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

async function seedReadModelClaimHistories(pool, companyId) {
  await withCompanyTx(pool, companyId, async (client) => {
    await client.query(
      `insert into warranty.claim_resolution_revisions
         (company_id, claim_id, revision, line_count, actor_id, reason, recorded_at)
       select $1,
              c.id,
              1,
              1,
              'bench-seed',
              'bench seeded resolution',
              timestamptz '2026-03-01T01:00:00.000Z'
         from warranty.claims c
        where mod(substring(c.id from 4)::int, 100) in (2, 4, 14, 19)`,
      [companyId],
    );
    await client.query(
      `insert into warranty.claim_resolution_lines
         (company_id, claim_id, revision, line_id, kind, quantity, effect, description, notes)
       select $1,
              c.id,
              1,
              'line-' || mod(substring(c.id from 4)::int, 100)::text,
              case mod(substring(c.id from 4)::int, 100)
                when 4 then 'repair'
                when 14 then 'refund'
                when 19 then 'replacement'
                else 'repair'
              end,
              case when mod(substring(c.id from 4)::int, 100) in (14, 19)
                   then g.quantity
                   else '1' end,
              case mod(substring(c.id from 4)::int, 100)
                when 14 then 'terminate'
                when 19 then 'transfer'
                else 'preserve'
              end,
              case mod(substring(c.id from 4)::int, 100)
                when 14 then 'bench seeded termination'
                else null
              end,
              null
         from warranty.claims c
         join warranty.grants g
           on g.company_id = c.company_id and g.id = c.grant_id
        where mod(substring(c.id from 4)::int, 100) in (2, 4, 14, 19)`,
      [companyId],
    );
    await client.query(
      `insert into warranty.claim_resolutions (company_id, claim_id, current_revision)
       select $1, c.id, 1
         from warranty.claims c
        where mod(substring(c.id from 4)::int, 100) in (2, 4, 14, 19)`,
      [companyId],
    );
    await client.query(
      `insert into warranty.grant_coverage_reservations
         (company_id, grant_id, claim_id, revision, line_id, quantity, executed_baseline, status,
          created_at, released_at, released_actor_id, release_reason)
       select $1,
              c.grant_id,
              c.id,
              1,
              'line-2',
              '1',
              '0',
              'active',
              timestamptz '2026-05-01T00:00:00.000Z',
              null,
              null,
              null
         from warranty.claims c
        where mod(substring(c.id from 4)::int, 100) = 2`,
      [companyId],
    );
    await client.query(
      `insert into warranty.grant_coverage_reservations
         (company_id, grant_id, claim_id, revision, line_id, quantity, executed_baseline, status,
          created_at, released_at, released_actor_id, release_reason)
       select $1,
              c.grant_id,
              c.id,
              1,
              'line-4',
              '1',
              '0',
              'consumed',
              timestamptz '2026-03-01T10:00:00.000Z',
              timestamptz '2026-03-01T21:00:00.000Z',
              'bench-seed',
              'bench seeded consumed'
         from warranty.claims c
        where mod(substring(c.id from 4)::int, 100) = 4`,
      [companyId],
    );
    await client.query(
      `insert into warranty.claim_executions
         (company_id, id, grant_id, claim_id, revision, line_id, kind, effect, quantity,
          reference_source, reference_resource_type, reference_resource_id, occurred_at,
          recorded_at, actor_id, process)
       select $1,
              'rm-exec-' || substring(c.id from 4),
              c.grant_id,
              c.id,
              1,
              'line-' || mod(substring(c.id from 4)::int, 100)::text,
              case mod(substring(c.id from 4)::int, 100)
                when 4 then 'repair'
                when 14 then 'refund'
                else 'replacement'
              end,
              case mod(substring(c.id from 4)::int, 100)
                when 4 then 'preserve'
                when 14 then 'terminate'
                else 'transfer'
              end,
              case when mod(substring(c.id from 4)::int, 100) in (14, 19)
                   then g.quantity
                   else '1' end,
              case mod(substring(c.id from 4)::int, 100)
                when 4 then 'workorder'
                when 14 then 'billing'
                else 'host'
              end,
              case mod(substring(c.id from 4)::int, 100)
                when 4 then 'work-order'
                when 14 then 'refund-confirmation'
                else 'replacement-delivery'
              end,
              case mod(substring(c.id from 4)::int, 100)
                when 4 then 'rm-wo-' || substring(c.id from 4)
                when 14 then 'rm-refund-' || substring(c.id from 4)
                else 'rm-transfer-' || substring(c.id from 4)
              end,
              timestamptz '2026-03-01T20:00:00.000Z',
              timestamptz '2026-03-01T21:00:00.000Z',
              'bench-seed',
              'bench'
         from warranty.claims c
         join warranty.grants g
           on g.company_id = c.company_id and g.id = c.grant_id
        where mod(substring(c.id from 4)::int, 100) in (4, 14, 19)`,
      [companyId],
    );
  });
}

async function prepareDeepCursor({ fetchPage, totalItems, label }) {
  const totalPages = Math.max(1, Math.ceil(totalItems / DEEP_PAGE_LIMIT));
  if (totalPages < 2) {
    throw new Error(`${label}: dataset too small for cursor traversal (${String(totalItems)})`);
  }
  const startPages = Math.max(1, Math.min(DEEP_MAX_START_PAGES, Math.floor(totalPages / 4)));
  let cursor;
  for (let pageIndex = 0; pageIndex < startPages; pageIndex += 1) {
    const page = await fetchPage({
      limit: DEEP_PAGE_LIMIT,
      ...(cursor !== undefined ? { cursor } : {}),
    });
    if (pageIndex < startPages - 1 && page.nextCursor === undefined) {
      throw new Error(`${label}: deep cursor prefix ended before page ${String(startPages)}`);
    }
    cursor = page.nextCursor;
  }
  if (cursor === undefined) {
    throw new Error(`${label}: deep cursor start has no continuation cursor`);
  }
  const remainingPages = totalPages - startPages;
  return {
    cursor,
    pageLimit: DEEP_PAGE_LIMIT,
    traversalPages: Math.max(1, Math.min(DEEP_TRAVERSAL_PAGES, remainingPages)),
    expectedStartIndex: startPages * DEEP_PAGE_LIMIT,
    totalPages,
    startPages,
  };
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

function buildSpecs(engine, context) {
  const { size, claimsCount, deepState } = context;
  const narrowCount = narrowExpiringWindowCount(size);
  const terminatedCount = countWithRemainder(claimsCount, 100, 14);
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
    {
      name: "listGrants-status-at-whole-company-total",
      maxCalls: WORST_CASE_CALL_CAP,
      params: {
        query: "listGrants",
        filter: "status=active,at (sin counterparty/direction)",
        scope: "whole-company",
        total: true,
      },
      async run() {
        const page = await engine.grants.listGrants({
          status: "active",
          at: QUERY_AT_ISO,
          page: { limit: 20, total: true },
        });
        if (typeof page.total !== "number" || page.total <= page.items.length) {
          throw new Error(
            `listGrants whole-company total ${String(page.total)} items ${String(page.items.length)}`,
          );
        }
        if (page.items.length === 0) {
          throw new Error("listGrants whole-company returned no rows");
        }
        return { total: page.total, items: page.items.length };
      },
      validate: (value) => value.total > value.items && value.items > 0,
    },
    {
      name: "listCoverage-status-at-whole-company-total",
      maxCalls: WORST_CASE_CALL_CAP,
      params: {
        query: "listCoverage",
        filter: "status=active,at (sin counterparty/direction)",
        scope: "whole-company",
        total: true,
      },
      async run() {
        const page = await engine.grants.listCoverage({
          status: "active",
          at: QUERY_AT_ISO,
          page: { limit: 20, total: true },
        });
        if (typeof page.total !== "number" || page.total <= page.items.length) {
          throw new Error(
            `listCoverage whole-company total ${String(page.total)} items ${String(page.items.length)}`,
          );
        }
        if (page.items.length === 0) {
          throw new Error("listCoverage whole-company returned no rows");
        }
        if (!page.items.every((item) => item.status === "active")) {
          throw new Error("listCoverage whole-company returned a non-active item");
        }
        if (!page.items.some((item) => item.history.activations.length > 0)) {
          throw new Error("listCoverage whole-company page has no activation histories");
        }
        if (!page.items.some((item) => item.balance.reserved !== "0")) {
          throw new Error("listCoverage whole-company page has no reserved balance");
        }
        return { total: page.total, items: page.items.length };
      },
      validate: (value) => value.total > value.items && value.items > 0,
    },
    {
      name: "listCoverage-status-terminated-whole-company",
      maxCalls: WORST_CASE_CALL_CAP,
      params: {
        query: "listCoverage",
        filter: "status=terminated,at (sin counterparty/direction)",
        scope: "whole-company",
        total: false,
      },
      async run() {
        const page = await engine.grants.listCoverage({
          status: "terminated",
          at: QUERY_AT_ISO,
          page: { limit: 5 },
        });
        if (terminatedCount > 0 && page.items.length === 0) {
          throw new Error("listCoverage terminated whole-company returned no rows");
        }
        if (page.items.length !== Math.min(5, terminatedCount)) {
          throw new Error(
            `listCoverage terminated items ${String(page.items.length)} != ${String(Math.min(5, terminatedCount))}`,
          );
        }
        if (terminatedCount > 5 && page.nextCursor === undefined) {
          throw new Error("listCoverage terminated page did not expose nextCursor");
        }
        if (!page.items.every((item) => item.status === "terminated")) {
          throw new Error("listCoverage terminated returned non-terminated item");
        }
        return { items: page.items.length };
      },
      validate: (value) => terminatedCount === 0 || value.items > 0,
    },
    {
      name: "listExpiringGrants-whole-company-normal-window-total",
      maxCalls: WORST_CASE_CALL_CAP,
      params: {
        query: "listExpiringGrants",
        filter: "from,to,at (sin counterparty/direction)",
        window: "normal",
        scope: "whole-company",
        total: true,
      },
      async run() {
        const page = await engine.grants.listExpiringGrants({
          from: EXPIRING_FROM,
          to: EXPIRING_TO,
          at: QUERY_AT_ISO,
          page: { limit: 20, total: true },
        });
        if (typeof page.total !== "number" || page.total <= page.items.length) {
          throw new Error(
            `listExpiringGrants normal total ${String(page.total)} items ${String(page.items.length)}`,
          );
        }
        if (page.items.length === 0) {
          throw new Error("listExpiringGrants normal window returned no rows");
        }
        for (const item of page.items) {
          if (item.endsAt === undefined) {
            throw new Error("listExpiringGrants normal item without endsAt");
          }
          if (item.endsAt < EXPIRING_FROM || item.endsAt > EXPIRING_TO) {
            throw new Error(`listExpiringGrants normal item out of window: ${item.endsAt}`);
          }
        }
        return { total: page.total, items: page.items.length };
      },
      validate: (value) => value.total > value.items && value.items > 0,
    },
    {
      name: "listExpiringGrants-whole-company-narrow-window",
      maxCalls: WORST_CASE_CALL_CAP,
      params: {
        query: "listExpiringGrants",
        filter: "from=2026-09-15,to=2026-09-16,at (sin counterparty/direction)",
        window: "narrow-few-results",
        scope: "whole-company",
        total: false,
      },
      async run() {
        const page = await engine.grants.listExpiringGrants({
          from: NARROW_EXPIRING_FROM,
          to: NARROW_EXPIRING_TO,
          at: QUERY_AT_ISO,
          page: { limit: 5 },
        });
        const expectedItems = Math.min(5, narrowCount);
        if (narrowCount > 0 && page.items.length === 0) {
          throw new Error("listExpiringGrants narrow window returned no rows");
        }
        if (page.items.length !== expectedItems) {
          throw new Error(
            `listExpiringGrants narrow items ${String(page.items.length)} != ${String(expectedItems)}`,
          );
        }
        if (narrowCount > 5 && page.nextCursor === undefined) {
          throw new Error("listExpiringGrants narrow page did not expose nextCursor");
        }
        for (const item of page.items) {
          if (item.endsAt === undefined) {
            throw new Error("listExpiringGrants narrow item without endsAt");
          }
          if (item.endsAt < NARROW_EXPIRING_FROM || item.endsAt > NARROW_EXPIRING_TO) {
            throw new Error(`listExpiringGrants narrow item out of window: ${item.endsAt}`);
          }
        }
        return { items: page.items.length };
      },
      validate: (value) => narrowCount === 0 || value.items > 0,
    },
    {
      name: "listClaims-all-total",
      maxCalls: WORST_CASE_CALL_CAP,
      params: {
        query: "listClaims",
        filter: "sin filtros (empresa completa)",
        scope: "whole-company",
        total: true,
      },
      async run() {
        const page = await engine.claims.listClaims({ page: { limit: 20, total: true } });
        if (page.total !== claimsCount) {
          throw new Error(`listClaims all total ${String(page.total)} != ${String(claimsCount)}`);
        }
        if (page.items.length === 0) {
          throw new Error("listClaims all returned no rows");
        }
        return { total: page.total, items: page.items.length };
      },
      validate: (value) => value.total === claimsCount && value.items > 0,
    },
    {
      name: "listGrants-whole-company-deep-cursor",
      maxCalls: WORST_CASE_CALL_CAP,
      params: {
        query: "listGrants",
        pagination: "cursor-opaco-v1",
        scope: "whole-company",
        pageLimit: DEEP_PAGE_LIMIT,
        traversalPages: deepState.grants.traversalPages,
        deepStartOffset: deepState.grants.expectedStartIndex,
      },
      async run() {
        const deep = deepState.grants;
        let cursor = deep.cursor;
        let items = 0;
        let pages = 0;
        let expected = deep.expectedStartIndex;
        for (let pageIndex = 0; pageIndex < deep.traversalPages; pageIndex += 1) {
          const page = await engine.grants.listGrants({
            page: { limit: deep.pageLimit, cursor },
          });
          pages += 1;
          items += page.items.length;
          for (const item of page.items) {
            const match = /^q-(\d+)$/.exec(item.id);
            if (match === null || Number(match[1]) !== expected) {
              throw new Error(
                `listGrants deep cursor gap/duplicate at ${String(expected)}: ${item.id}`,
              );
            }
            expected += 1;
          }
          if (pageIndex < deep.traversalPages - 1) {
            if (page.nextCursor === undefined) {
              throw new Error("listGrants deep cursor ended before traversal pages completed");
            }
            cursor = page.nextCursor;
          }
        }
        return { pages, items };
      },
      validate: (value) => value.pages > 1 && value.items > 0,
    },
    {
      name: "listClaims-whole-company-deep-cursor",
      maxCalls: WORST_CASE_CALL_CAP,
      params: {
        query: "listClaims",
        pagination: "cursor-opaco-v1",
        scope: "whole-company",
        pageLimit: DEEP_PAGE_LIMIT,
        traversalPages: deepState.claims.traversalPages,
        deepStartOffset: deepState.claims.expectedStartIndex,
      },
      async run() {
        const deep = deepState.claims;
        let cursor = deep.cursor;
        let items = 0;
        let pages = 0;
        let expected = deep.expectedStartIndex;
        for (let pageIndex = 0; pageIndex < deep.traversalPages; pageIndex += 1) {
          const page = await engine.claims.listClaims({
            page: { limit: deep.pageLimit, cursor },
          });
          pages += 1;
          items += page.items.length;
          for (const item of page.items) {
            const match = /^rc-(\d+)$/.exec(item.id);
            if (match === null || Number(match[1]) !== expected) {
              throw new Error(
                `listClaims deep cursor gap/duplicate at ${String(expected)}: ${item.id}`,
              );
            }
            expected += 1;
          }
          if (pageIndex < deep.traversalPages - 1) {
            if (page.nextCursor === undefined) {
              throw new Error("listClaims deep cursor ended before traversal pages completed");
            }
            cursor = page.nextCursor;
          }
        }
        return { pages, items };
      },
      validate: (value) => value.pages > 1 && value.items > 0,
    },
  ];
}

function callsForSpec(spec, options) {
  const base = options.workloads.readModels;
  const cap = spec.maxCalls ?? Number.POSITIVE_INFINITY;
  return Math.min(base, cap);
}

function addSpecCounters(count, value) {
  for (const [key, amount] of Object.entries(value)) {
    if (typeof amount === "number" && Number.isFinite(amount)) {
      count(key, amount);
    }
  }
}

export const pgReadModels = {
  name: "pg-read-models",
  needsDb: true,
  description:
    "Fachada publica y read models paginados (cursor opaco, total opt-in, filtros status/at, " +
    "listExpiringGrants con at obligatorio, listClaims y politicas aplicables) sobre PostgreSQL " +
    "real con datasets 10k/100k/1M, historias hijas deterministas (activaciones, slices, " +
    "reservas, ejecuciones, terminaciones/reemplazos), casos worst-case de empresa completa, " +
    "paginacion profunda y captura EXPLAIN ANALYZE de SQL representativo.",
  async run({ options, runIndex, pool, monitor, database }) {
    const cases = [];
    const sanityFailures = [];
    const explainSamples = [];
    const claimCap = EXPLAIN_LIMIT;
    for (const size of options.datasets) {
      const companyId = `bench-read-models-r${String(runIndex + 1)}-s${String(size)}`;
      const scope = scopeFor(companyId);
      const feed = await seedQueryDataset({
        pool,
        companyId,
        size,
        seed: options.seed,
        histories: true,
      });
      const claimsCount = Math.min(size, claimCap);
      await seedReadModelClaims(pool, companyId, size, claimsCount);
      await seedReadModelClaimHistories(pool, companyId);
      if (database !== undefined && database !== null && database.adminPool !== undefined) {
        await database.adminPool.query("analyze warranty.grants");
        await database.adminPool.query("analyze warranty.claims");
        await database.adminPool.query("analyze warranty.grant_activations");
        await database.adminPool.query("analyze warranty.grant_date_corrections");
        await database.adminPool.query("analyze warranty.grant_cancellations");
        await database.adminPool.query("analyze warranty.grant_evidence");
        await database.adminPool.query("analyze warranty.grant_invoice_slices");
        await database.adminPool.query("analyze warranty.grant_coverage_reservations");
        await database.adminPool.query("analyze warranty.claim_executions");
        await database.adminPool.query("analyze warranty.claim_resolution_revisions");
        await database.adminPool.query("analyze warranty.claim_resolution_lines");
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
             (select count(*)::int from warranty.grants
               where origin = 'replacement') as replacement_grants,
             (select count(*)::int from warranty.claims) as claims,
             (select count(*)::int from warranty.policies) as policies,
             (select count(*)::int from warranty.grant_activations) as activations,
             (select count(*)::int from warranty.grant_invoice_slices) as invoice_slices,
             (select count(*)::int from warranty.grant_cancellations) as cancellations,
             (select count(*)::int from warranty.grant_coverage_reservations) as reservations,
             (select count(*)::int from warranty.claim_executions) as executions,
             (select count(*)::int from warranty.claim_resolution_revisions) as revisions`,
        );
        return rows[0];
      });
      const expectedGrants = feed.historyCounts ?? expectedGrantHistoryCounts(size);
      const expectedClaims = expectedClaimHistoryCounts(claimsCount);
      if (counts.grants !== size) {
        sanityFailures.push(
          `read-models s${String(size)}: seeded grants ${String(counts.grants)} != ${String(size)}`,
        );
      }
      if (counts.replacement_grants !== expectedGrants.replacementGrants) {
        sanityFailures.push(
          `read-models s${String(size)}: replacement grants ${String(counts.replacement_grants)} != ${String(expectedGrants.replacementGrants)}`,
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
      const historyChecks = [
        ["activations", expectedGrants.activations],
        ["invoice_slices", expectedGrants.invoiceSlices],
        ["cancellations", expectedGrants.cancellations],
        ["reservations", expectedClaims.reservations],
        ["executions", expectedClaims.executions],
        ["revisions", expectedClaims.resolutionRevisions],
      ];
      for (const [key, expected] of historyChecks) {
        if (counts[key] !== expected) {
          sanityFailures.push(
            `read-models s${String(size)}: seeded ${key} ${String(counts[key])} != ${String(expected)}`,
          );
        }
        if (expected > 0 && counts[key] === 0) {
          sanityFailures.push(
            `read-models s${String(size)}: ${key} histories are empty for a dataset that must seed them`,
          );
        }
      }

      const deepState = {
        grants: await prepareDeepCursor({
          fetchPage: (page) => engine.grants.listGrants({ page }),
          totalItems: counts.grants,
          label: `s${String(size)}/grants`,
        }),
        claims: await prepareDeepCursor({
          fetchPage: (page) => engine.claims.listClaims({ page }),
          totalItems: counts.claims,
          label: `s${String(size)}/claims`,
        }),
      };

      // listExpiringGrants exige `at` explicito; se valida una vez por dataset sin escribir estado.
      const missingAt = await engine.grants
        .listExpiringGrants({ from: EXPIRING_FROM, to: EXPIRING_TO })
        .then(
          () => null,
          (error) => error,
        );
      if (missingAt === null || missingAt.name !== "InvalidGrantQueryError") {
        sanityFailures.push(
          `read-models s${String(size)}: listExpiringGrants without at did not reject`,
        );
      }

      const specs = buildSpecs(engine, { size, claimsCount, deepState });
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
          label: "grants-unfiltered-order",
          datasetSize: size,
          run: () => wrappedEngine.grants.listGrants({ page: { limit: 20 } }),
          pick: (queries) => pickSql(queries, "from warranty.grants g"),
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
          label: "grants-status-sql-pushdown",
          datasetSize: size,
          run: () =>
            wrappedEngine.grants.listGrants({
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
          label: "coverage-status-sql-pushdown",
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
          label: "coverage-reservations-load",
          datasetSize: size,
          run: () =>
            wrappedEngine.grants.listCoverage({
              at: QUERY_AT_ISO,
              status: "active",
              page: { limit: 20 },
            }),
          pick: (queries) => pickSql(queries, "from warranty.grant_coverage_reservations"),
        }),
      );
      explainSamples.push(
        await captureExplainSample({
          pool,
          capture,
          companyId,
          label: "expiring-window-sql-pushdown",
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
          label: "expiring-narrow-sql-pushdown",
          datasetSize: size,
          run: () =>
            wrappedEngine.grants.listExpiringGrants({
              from: NARROW_EXPIRING_FROM,
              to: NARROW_EXPIRING_TO,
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
      explainSamples.push(
        await captureExplainSample({
          pool,
          capture,
          companyId,
          label: "claims-unfiltered-cursor",
          datasetSize: size,
          run: () => wrappedEngine.claims.listClaims({ page: { limit: 50 } }),
          pick: (queries) => pickSql(queries, "from warranty.claims c"),
        }),
      );
      explainSamples.push(
        await captureExplainSample({
          pool,
          capture,
          companyId,
          label: "claims-total-count",
          datasetSize: size,
          run: () => wrappedEngine.claims.listClaims({ page: { limit: 20, total: true } }),
          pick: (queries) => pickSql(queries, "count(*)::int as count from warranty.claims c"),
        }),
      );
      for (const concurrency of options.concurrencies) {
        for (const spec of specs) {
          const callCount = callsForSpec(spec, options);
          const capped = spec.maxCalls !== undefined;
          const caseConcurrency = capped ? Math.min(concurrency, callCount) : concurrency;
          const warmCount = capped
            ? Math.min(callCount, warmupCount(options.warmups.readModels, caseConcurrency))
            : warmupCount(options.warmups.readModels, concurrency);
          const warmupTasks = Array.from({ length: warmCount }, () => async () => {
            await spec.run();
          });
          let next = 0;
          const worker = async ({ measure, count }) => {
            for (;;) {
              const current = next;
              next += 1;
              if (current >= callCount) return;
              const outcome = await measure(() => spec.run());
              if (outcome.ok) addSpecCounters(count, outcome.value);
            }
          };
          const raw = await measureCase({
            name: capped
              ? `dataset=${String(size)}/${spec.name}/profile-${String(concurrency)}/effective-${String(caseConcurrency)}`
              : `dataset=${String(size)}/${spec.name}/concurrency=${String(concurrency)}`,
            params: {
              datasetSize: size,
              ...spec.params,
              concurrency: caseConcurrency,
              ...(caseConcurrency === concurrency ? {} : { profileConcurrency: concurrency }),
              calls: callCount,
              warmupCalls: warmCount,
              sampleMode: capped ? "capped-worst-case" : "profile",
              ...(capped ? { maxCalls: spec.maxCalls } : {}),
            },
            concurrency: caseConcurrency,
            operations: callCount,
            monitor,
            worker,
            warmupTasks,
          });
          cases.push(raw);
        }
      }
    }
    return { cases, sanityFailures, explainSamples };
  },
};
