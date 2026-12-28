import type { PoolClient } from "pg";
import {
  compareUtf8,
  cursorPageFromEntries,
  latestLifecycleInstant,
  prepareApplicablePoliciesQuery,
  prepareListClaimsQuery,
  prepareListCoverageQuery,
  prepareListExpiringGrantsQuery,
  prepareListGrantsQuery,
  prepareListPoliciesQuery,
  projectGrantCoverageDto,
  projectGrantDto,
  resolveProjectedCoverageState,
} from "@pazos-dev/warranty-core/internal";
import type {
  ApplicablePolicyDto,
  ClaimDto,
  ClaimStatus,
  CursorEntry,
  CursorPage,
  GrantCoverageDto,
  GrantDto,
  GrantLifecycleProjection,
  GrantProjection,
  GrantStatus,
  NormalizedGrantSearchFilter,
  PageWindow,
  PolicyDto,
  ProjectedExecution,
  ProjectedReservation,
  ProjectedSlice,
  WarrantyReadModel,
} from "@pazos-dev/warranty-core/internal";

import { WarrantyPostgresError } from "./errors.js";
import type { PgSession } from "./pg-session.js";

const POLICY_COLUMNS =
  "id, name, description, direction, starts_on, term_length, term_unit, coverage, " +
  "replacement_policy, active, version";
const GRANT_COLUMNS =
  "g.id, g.direction, g.subject_kind, g.sellable_id, g.unit_id, g.quantity, " +
  "g.physical_references, g.counterparty_id, g.snapshot, g.origin, g.starts_on, g.recorded_at, " +
  "g.occurred_at, g.starts_at, g.ends_at, g.producer, g.fact_kind, g.fact_id, " +
  "g.source_document_id, g.source_line_id, g.source_unit_id, g.actor_id, g.reason, " +
  "g.historical_state, g.historical_fact_verified, g.replacement_provenance";
const GRANT_CHUNK_SIZE = 250;

interface PolicyRow {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly direction: string;
  readonly starts_on: string;
  readonly term_length: string;
  readonly term_unit: string;
  readonly coverage: unknown;
  readonly replacement_policy: string;
  readonly active: boolean;
  readonly version: number;
}

interface ApplicableRow extends PolicyRow {
  readonly assignment_id: string;
  readonly specificity: string;
}

interface GrantRow {
  readonly id: string;
  readonly direction: string;
  readonly subject_kind: string;
  readonly sellable_id: string;
  readonly unit_id: string | null;
  readonly quantity: string;
  readonly physical_references: unknown;
  readonly counterparty_id: string;
  readonly snapshot: unknown;
  readonly origin: string;
  readonly starts_on: string;
  readonly recorded_at: Date | string;
  readonly occurred_at: Date | string | null;
  readonly starts_at: Date | string | null;
  readonly ends_at: Date | string | null;
  readonly producer: string | null;
  readonly fact_kind: string | null;
  readonly fact_id: string | null;
  readonly source_document_id: string | null;
  readonly source_line_id: string | null;
  readonly source_unit_id: string | null;
  readonly actor_id: string | null;
  readonly reason: string | null;
  readonly historical_state: string | null;
  readonly historical_fact_verified: boolean;
  readonly replacement_provenance: unknown;
}

interface EvidenceRow {
  readonly grant_id: string;
  readonly document_id: string;
  readonly kind: string;
  readonly description: string | null;
  readonly added_at: Date | string;
  readonly actor_id: string;
}

interface ActivationRow {
  readonly grant_id: string;
  readonly id: string;
  readonly trigger_kind: string;
  readonly starts_at: Date | string | null;
  readonly pending_reason: string | null;
  readonly fact_key: string;
  readonly actor_id: string | null;
  readonly reason: string | null;
  readonly recorded_at: Date | string;
}

interface CorrectionRow {
  readonly grant_id: string;
  readonly id: string;
  readonly previous_starts_at: Date | string | null;
  readonly previous_ends_at: Date | string | null;
  readonly new_starts_at: Date | string;
  readonly new_ends_at: Date | string;
  readonly actor_id: string;
  readonly reason: string;
  readonly fact_key: string;
  readonly recorded_at: Date | string;
}

interface CancellationRow {
  readonly grant_id: string;
  readonly id: string;
  readonly actor_id: string;
  readonly reason: string;
  readonly fact_key: string;
  readonly recorded_at: Date | string;
}

interface SliceRow {
  readonly grant_id: string;
  readonly fact_id: string;
  readonly quantity: string | null;
  readonly unit_id: string | null;
  readonly occurred_at: Date | string;
  readonly recorded_at: Date | string;
}

interface ReservationRow {
  readonly grant_id: string;
  readonly claim_id: string;
  readonly revision: number;
  readonly line_id: string;
  readonly quantity: string;
  readonly executed_baseline: string;
  readonly status: string;
  readonly created_at: Date | string;
  readonly released_at: Date | string | null;
}

interface ExecutionRow {
  readonly grant_id: string;
  readonly claim_id: string;
  readonly line_id: string;
  readonly effect: string;
  readonly quantity: string;
  readonly occurred_at: Date | string;
  readonly recorded_at: Date | string;
}

interface ClaimRow {
  readonly id: string;
  readonly grant_id: string;
  readonly counterparty_id: string;
  readonly quantity: string;
  readonly description: string;
  readonly status: string;
  readonly actor_id: string;
  readonly opened_at: Date | string;
  readonly closed_at: Date | string | null;
  readonly version: number;
  readonly related_claim_id: string | null;
  readonly authorization_reference: string | null;
  readonly authorization_reason: string | null;
  readonly authorization_evidence_document_id: string | null;
  readonly current_resolution_revision: number | null;
  readonly evidence_json: unknown;
  readonly transitions_json: unknown;
}

export function createPgWarrantyReadModel(session: PgSession): WarrantyReadModel {
  return {
    async listPolicies(filter) {
      return session.withCompany((client) => listPolicies(client, filter));
    },
    async getApplicablePolicies(input) {
      return session.withCompany((client) => getApplicablePolicies(client, input));
    },
    async listGrants(filter) {
      return session.withCompany((client) => listGrants(client, filter));
    },
    async listCoverage(filter) {
      return session.withCompany((client) => listCoverage(client, filter));
    },
    async listExpiringGrants(input) {
      return session.withCompany((client) => listExpiringGrants(client, input));
    },
    async listClaims(filter) {
      return session.withCompany((client) => listClaims(client, filter));
    },
  };
}

async function listPolicies(
  client: PoolClient,
  filterInput: Parameters<WarrantyReadModel["listPolicies"]>[0],
): Promise<CursorPage<PolicyDto>> {
  const { filter, window } = prepareListPoliciesQuery(filterInput);
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (filter.direction !== undefined) {
    values.push(filter.direction);
    conditions.push(`p.direction = $${values.length}`);
  }
  if (filter.activeOnly === true) {
    conditions.push("p.active = true");
  }
  if (filter.sellableId !== undefined) {
    values.push(filter.sellableId);
    conditions.push(
      `exists (select 1 from warranty.policy_assignments a ` +
        `where a.policy_id = p.id and a.sellable_id = $${values.length})`,
    );
  }
  const baseWhere = conditions.length === 0 ? "" : ` where ${conditions.join(" and ")}`;
  let total: number | undefined;
  if (window.includeTotal) {
    const counted = await client.query<{ readonly count: number }>(
      `select count(*)::int as count from warranty.policies p${baseWhere}`,
      values,
    );
    total = counted.rows[0]?.count ?? 0;
  }
  const pageConditions = [...conditions];
  const pageValues = [...values];
  if (window.after !== null) {
    pageValues.push(window.after.id);
    pageConditions.push(`p.id collate "C" > $${pageValues.length}`);
  }
  const where = pageConditions.length === 0 ? "" : ` where ${pageConditions.join(" and ")}`;
  pageValues.push(window.limit + 1);
  const result = await client.query<PolicyRow>(
    `select ${POLICY_COLUMNS.replace(/([a-z_]+)/g, "p.$1")} from warranty.policies p${where}
      order by p.id collate "C" asc limit $${pageValues.length}`,
    pageValues,
  );
  const entries = result.rows.map((row) => {
    const item = policyRowToDto(row);
    return { item, keys: [] as readonly string[], id: item.id };
  });
  return cursorPageFromEntries(window, entries, total);
}

async function getApplicablePolicies(
  client: PoolClient,
  input: Parameters<WarrantyReadModel["getApplicablePolicies"]>[0],
): Promise<CursorPage<ApplicablePolicyDto>> {
  const { filter, window } = prepareApplicablePoliciesQuery(input);
  const values: unknown[] = [filter.direction, filter.sellableId];
  let assignmentCondition = "a.counterparty_id is null";
  if (filter.counterpartyId !== undefined) {
    values.push(filter.counterpartyId);
    assignmentCondition = `(a.counterparty_id is null or a.counterparty_id = $${values.length})`;
  }
  const policyFilter = (withCursor: boolean) => {
    const conditions = [
      "p.active = true",
      "p.direction = $1",
      `exists (select 1 from warranty.policy_assignments a ` +
        `where a.policy_id = p.id and a.sellable_id = $2 and a.active and ${assignmentCondition})`,
    ];
    const queryValues = [...values];
    if (withCursor && window.after !== null) {
      queryValues.push(window.after.id);
      conditions.push(`p.id collate "C" > $${queryValues.length}`);
    }
    return { conditions, values: queryValues };
  };
  let total: number | undefined;
  if (window.includeTotal) {
    const filterQuery = policyFilter(false);
    const counted = await client.query<{ readonly count: number }>(
      `select count(*)::int as count from warranty.policies p
        where ${filterQuery.conditions.join(" and ")}`,
      filterQuery.values,
    );
    total = counted.rows[0]?.count ?? 0;
  }
  const pageFilter = policyFilter(true);
  const limitParam = pageFilter.values.length + 1;
  pageFilter.values.push(window.limit + 1);
  const result = await client.query<ApplicableRow>(
    `with matched as (
       select ${POLICY_COLUMNS.replace(/([a-z_]+)/g, "p.$1")}
         from warranty.policies p
        where ${pageFilter.conditions.join(" and ")}
        order by p.id collate "C" asc
        limit $${limitParam}
     )
     select m.*, a.id as assignment_id,
            case when a.counterparty_id is null then 'general' else 'counterparty' end
              as specificity
       from matched m
       join warranty.policy_assignments a
         on a.policy_id = m.id and a.sellable_id = $2 and a.active and ${assignmentCondition}
      order by m.id collate "C" asc, a.id collate "C" asc`,
    pageFilter.values,
  );
  interface ApplicableGroup {
    readonly policy: PolicyDto;
    readonly assignments: {
      readonly assignmentId: string;
      readonly specificity: "general" | "counterparty";
    }[];
  }
  const grouped = new Map<string, ApplicableGroup>();
  for (const row of result.rows) {
    let group = grouped.get(row.id);
    if (group === undefined) {
      group = { policy: policyRowToDto(row), assignments: [] };
      grouped.set(row.id, group);
    }
    group.assignments.push({
      assignmentId: row.assignment_id,
      specificity: row.specificity === "counterparty" ? "counterparty" : "general",
    });
  }
  const entries = [...grouped.values()].map((group) => ({
    item: { policy: group.policy, assignments: group.assignments },
    keys: [] as readonly string[],
    id: group.policy.id,
  }));
  return cursorPageFromEntries(window, entries, total);
}

async function listGrants(
  client: PoolClient,
  filterInput: Parameters<WarrantyReadModel["listGrants"]>[0],
): Promise<CursorPage<GrantDto>> {
  const { filter, window } = prepareListGrantsQuery(filterInput);
  if (filter.status === undefined) {
    const { where, values } = buildGrantQuery(filter, window.after);
    const pageValues = [...values, window.limit + 1];
    const result = await client.query<GrantRow>(
      `select ${GRANT_COLUMNS} from warranty.grants g${where}
        order by g.recorded_at asc, g.id collate "C" asc
        limit $${pageValues.length}`,
      pageValues,
    );
    const evidence = await loadGrantEvidence(
      client,
      result.rows.map((row) => row.id),
    );
    const total = window.includeTotal
      ? await countGrants(client, buildGrantQuery(filter, null))
      : undefined;
    const entries = result.rows.map((row) => {
      const grant = grantProjectionFromRow(row, evidence.get(row.id) ?? []);
      return {
        item: projectGrantDto(grant),
        keys: [grant.recordedAt.toISOString()],
        id: grant.id,
      };
    });
    return cursorPageFromEntries(window, entries, total);
  }
  return scanGrantChunks(client, filter, window, {
    needCoverageFacts: true,
    needReservations: false,
    resolveAt: (grant, lifecycle, slices, executions) =>
      filter.at !== undefined
        ? new Date(filter.at)
        : latestLifecycleInstant(grant, lifecycle, slices, executions),
    matches: (grant, lifecycle, slices, executions, resolveAt) =>
      resolveProjectedCoverageState(
        grant,
        lifecycle,
        resolveAt ?? latestLifecycleInstant(grant, lifecycle, slices, executions),
        slices,
        executions,
      ).status === filter.status,
    project: (grant) => projectGrantDto(grant),
  });
}

async function listCoverage(
  client: PoolClient,
  filterInput: Parameters<WarrantyReadModel["listCoverage"]>[0],
): Promise<CursorPage<GrantCoverageDto>> {
  const { filter, window } = prepareListCoverageQuery(filterInput);
  const at = new Date(filter.at);
  if (filter.status === undefined) {
    const { where, values } = buildGrantQuery(filter, window.after);
    const pageValues = [...values, window.limit + 1];
    const result = await client.query<GrantRow>(
      `select ${GRANT_COLUMNS} from warranty.grants g${where}
        order by g.recorded_at asc, g.id collate "C" asc
        limit $${pageValues.length}`,
      pageValues,
    );
    const ids = result.rows.map((row) => row.id);
    const total = window.includeTotal
      ? await countGrants(client, buildGrantQuery(filter, null))
      : undefined;
    const facts = await loadGrantFacts(client, ids, true, true);
    const entries = result.rows.map((row) => {
      const loaded = facts.get(row.id);
      if (loaded === undefined) {
        throw WarrantyPostgresError.invalidRow(`grant ${row.id} projection metadata is missing`);
      }
      const item = projectGrantCoverageDto(
        loaded.grant,
        loaded.lifecycle,
        at,
        loaded.slices,
        loaded.reservations,
        loaded.executions,
      );
      return {
        item,
        keys: [loaded.grant.recordedAt.toISOString()],
        id: loaded.grant.id,
      };
    });
    return cursorPageFromEntries(window, entries, total);
  }
  return scanGrantChunks(client, filter, window, {
    needCoverageFacts: true,
    needReservations: true,
    matches: (grant, lifecycle, slices, executions) =>
      resolveProjectedCoverageState(grant, lifecycle, at, slices, executions).status ===
      filter.status,
    project: (grant, lifecycle, slices, reservations, executions) =>
      projectGrantCoverageDto(grant, lifecycle, at, slices, reservations, executions),
  });
}

async function listExpiringGrants(
  client: PoolClient,
  input: Parameters<WarrantyReadModel["listExpiringGrants"]>[0],
): Promise<CursorPage<GrantCoverageDto>> {
  const { filter, window } = prepareListExpiringGrantsQuery(input);
  const fromMs = new Date(filter.from).getTime();
  const toMs = new Date(filter.to).getTime();
  return scanGrantChunks(client, filter, window, {
    needCoverageFacts: true,
    needReservations: true,
    resolveAt: (grant, lifecycle, slices, executions) =>
      filter.at !== undefined
        ? new Date(filter.at)
        : latestLifecycleInstant(grant, lifecycle, slices, executions),
    matches: (grant, lifecycle, slices, executions, resolveAt) => {
      const at = resolveAt ?? latestLifecycleInstant(grant, lifecycle, slices, executions);
      const resolved = resolveProjectedCoverageState(grant, lifecycle, at, slices, executions);
      if (
        resolved.status === "cancelled" ||
        resolved.status === "terminated" ||
        resolved.status === "replaced" ||
        resolved.endsAt === undefined
      ) {
        return false;
      }
      const endsAt = resolved.endsAt.getTime();
      return endsAt >= fromMs && endsAt <= toMs;
    },
    project: (grant, lifecycle, slices, reservations, executions, resolveAt) => {
      const at = resolveAt ?? latestLifecycleInstant(grant, lifecycle, slices, executions);
      return projectGrantCoverageDto(grant, lifecycle, at, slices, reservations, executions);
    },
  });
}

async function scanGrantChunks<TItem>(
  client: PoolClient,
  filter: NormalizedGrantSearchFilter & {
    readonly status?: GrantStatus;
    readonly at?: string;
  },
  window: PageWindow,
  options: {
    readonly needCoverageFacts: boolean;
    readonly needReservations: boolean;
    readonly resolveAt?: (
      grant: GrantProjection,
      lifecycle: GrantLifecycleProjection,
      slices: readonly ProjectedSlice[],
      executions: readonly ProjectedExecution[],
    ) => Date;
    readonly matches: (
      grant: GrantProjection,
      lifecycle: GrantLifecycleProjection,
      slices: readonly ProjectedSlice[],
      executions: readonly ProjectedExecution[],
      resolveAt?: Date,
    ) => boolean;
    readonly project: (
      grant: GrantProjection,
      lifecycle: GrantLifecycleProjection,
      slices: readonly ProjectedSlice[],
      reservations: readonly ProjectedReservation[],
      executions: readonly ProjectedExecution[],
      resolveAt?: Date,
    ) => TItem;
  },
): Promise<CursorPage<TItem>> {
  const entries: CursorEntry<TItem>[] = [];
  let total = 0;
  let scanAfter = window.includeTotal ? null : window.after;
  const chunkLimit = Math.max(window.limit + 1, GRANT_CHUNK_SIZE);
  for (;;) {
    const { where, values } = buildGrantQuery(filter, scanAfter);
    values.push(chunkLimit);
    const result = await client.query<GrantRow>(
      `select ${GRANT_COLUMNS} from warranty.grants g${where}
        order by g.recorded_at asc, g.id collate "C" asc
        limit $${values.length}`,
      values,
    );
    if (result.rows.length === 0) break;
    const ids = result.rows.map((row) => row.id);
    const loaded = await loadGrantFacts(
      client,
      ids,
      options.needCoverageFacts,
      options.needReservations,
    );
    let stop = false;
    for (const row of result.rows) {
      const facts = loaded.get(row.id);
      if (facts === undefined) {
        throw WarrantyPostgresError.invalidRow(`grant ${row.id} projection metadata is missing`);
      }
      const resolveAt = options.resolveAt?.(
        facts.grant,
        facts.lifecycle,
        facts.slices,
        facts.executions,
      );
      if (
        !options.matches(facts.grant, facts.lifecycle, facts.slices, facts.executions, resolveAt)
      ) {
        continue;
      }
      total += 1;
      const after = window.after;
      if (
        after !== null &&
        compareOrderTuple(
          facts.grant.recordedAt.toISOString(),
          facts.grant.id,
          after.keys[0] ?? "",
          after.id,
        ) <= 0
      ) {
        continue;
      }
      if (entries.length <= window.limit) {
        entries.push({
          item: options.project(
            facts.grant,
            facts.lifecycle,
            facts.slices,
            facts.reservations,
            facts.executions,
            resolveAt,
          ),
          keys: [facts.grant.recordedAt.toISOString()],
          id: facts.grant.id,
        });
      }
      if (!window.includeTotal && entries.length > window.limit) {
        stop = true;
        break;
      }
    }
    if (stop) break;
    const last = result.rows[result.rows.length - 1];
    if (last === undefined) break;
    scanAfter = {
      keys: [toDate(last.recorded_at, "grant recorded_at", last.id).toISOString()],
      id: last.id,
    };
    if (result.rows.length < chunkLimit) break;
  }
  return cursorPageFromEntries(window, entries, window.includeTotal ? total : undefined);
}

function buildGrantQuery(
  filter: NormalizedGrantSearchFilter,
  after: { readonly keys: readonly string[]; readonly id: string } | null,
): { readonly where: string; readonly values: unknown[] } {
  const conditions: string[] = [];
  const values: unknown[] = [];
  const add = (sql: string, value: unknown): void => {
    values.push(value);
    conditions.push(sql.replace("$?", `$${values.length}`));
  };
  if (filter.direction !== undefined) add("g.direction = $?", filter.direction);
  if (filter.sellableId !== undefined) add("g.sellable_id = $?", filter.sellableId);
  if (filter.counterpartyId !== undefined) add("g.counterparty_id = $?", filter.counterpartyId);
  if (filter.unitId !== undefined) add("g.unit_id = $?", filter.unitId);
  if (filter.origin !== undefined) add("g.origin = $?", filter.origin);
  if (filter.sourceDocumentId !== undefined) {
    add("g.source_document_id = $?", filter.sourceDocumentId);
  }
  if (filter.physicalReference !== undefined) {
    values.push(filter.physicalReference.type, filter.physicalReference.value);
    const typeIndex = values.length - 1;
    const valueIndex = values.length;
    conditions.push(
      `exists (select 1 from jsonb_array_elements(g.physical_references) elem ` +
        `where elem->>'type' = $${typeIndex} and elem->>'value' = $${valueIndex})`,
    );
  }
  if (after !== null) {
    values.push(after.keys[0] ?? "");
    const dateIndex = values.length;
    values.push(after.id);
    const idIndex = values.length;
    conditions.push(
      `(g.recorded_at > $${dateIndex}::timestamptz ` +
        `or (g.recorded_at = $${dateIndex}::timestamptz and g.id collate "C" > $${idIndex}))`,
    );
  }
  return {
    where: conditions.length === 0 ? "" : ` where ${conditions.join(" and ")}`,
    values,
  };
}

async function countGrants(
  client: PoolClient,
  query: { readonly where: string; readonly values: unknown[] },
): Promise<number> {
  const result = await client.query<{ readonly count: number }>(
    `select count(*)::int as count from warranty.grants g${query.where}`,
    query.values,
  );
  return result.rows[0]?.count ?? 0;
}

async function loadGrantFacts(
  client: PoolClient,
  ids: readonly string[],
  needCoverageFacts: boolean,
  needReservations = false,
): Promise<
  Map<
    string,
    {
      readonly grant: GrantProjection;
      readonly lifecycle: GrantLifecycleProjection;
      readonly slices: readonly ProjectedSlice[];
      readonly reservations: readonly ProjectedReservation[];
      readonly executions: readonly ProjectedExecution[];
    }
  >
> {
  const evidence = await loadGrantEvidence(client, ids);
  const facts = new Map<
    string,
    {
      grant: GrantProjection;
      lifecycle: GrantLifecycleProjection;
      slices: readonly ProjectedSlice[];
      reservations: readonly ProjectedReservation[];
      executions: readonly ProjectedExecution[];
    }
  >();
  if (ids.length === 0) return facts;
  const rows = await client.query<GrantRow>(
    `select ${GRANT_COLUMNS} from warranty.grants g
      where g.id = any($1::text[]) order by g.recorded_at asc, g.id collate "C" asc`,
    [ids],
  );
  const lifecycles = needCoverageFacts
    ? await loadLifecycles(client, ids)
    : new Map<string, GrantLifecycleProjection>();
  const slices = needCoverageFacts
    ? await loadSlices(client, ids)
    : new Map<string, readonly ProjectedSlice[]>();
  const reservations = needReservations
    ? await loadReservations(client, ids)
    : new Map<string, readonly ProjectedReservation[]>();
  const executions = needCoverageFacts
    ? await loadExecutions(client, ids)
    : new Map<string, readonly ProjectedExecution[]>();
  for (const row of rows.rows) {
    const grant = grantProjectionFromRow(row, evidence.get(row.id) ?? []);
    facts.set(grant.id, {
      grant,
      lifecycle: lifecycles.get(grant.id) ?? emptyLifecycle(),
      slices: slices.get(grant.id) ?? [],
      reservations: reservations.get(grant.id) ?? [],
      executions: executions.get(grant.id) ?? [],
    });
  }
  return facts;
}

function emptyLifecycle(): GrantLifecycleProjection {
  return { activations: [], dateCorrections: [], cancellation: null };
}

async function loadGrantEvidence(
  client: PoolClient,
  grantIds: readonly string[],
): Promise<Map<string, readonly EvidenceRow[]>> {
  const grouped = new Map<string, EvidenceRow[]>();
  if (grantIds.length === 0) return grouped;
  const result = await client.query<EvidenceRow>(
    `select grant_id, document_id, kind, description, added_at, actor_id
       from warranty.grant_evidence
      where grant_id = any($1::text[]) and removed_at is null
      order by grant_id, document_id collate "C" asc`,
    [grantIds],
  );
  for (const row of result.rows) {
    const list = grouped.get(row.grant_id);
    if (list === undefined) grouped.set(row.grant_id, [row]);
    else list.push(row);
  }
  return grouped;
}

async function loadLifecycles(
  client: PoolClient,
  ids: readonly string[],
): Promise<Map<string, GrantLifecycleProjection>> {
  const activations = await client.query<ActivationRow>(
    `select grant_id, id, trigger_kind, starts_at, pending_reason, fact_key, actor_id, reason,
            recorded_at
       from warranty.grant_activations
      where grant_id = any($1::text[])
      order by grant_id, recorded_at asc, id collate "C" asc`,
    [ids],
  );
  const corrections = await client.query<CorrectionRow>(
    `select grant_id, id, previous_starts_at, previous_ends_at, new_starts_at, new_ends_at,
            actor_id, reason, fact_key, recorded_at
       from warranty.grant_date_corrections
      where grant_id = any($1::text[])
      order by grant_id, recorded_at asc, id collate "C" asc`,
    [ids],
  );
  const cancellations = await client.query<CancellationRow>(
    `select grant_id, id, actor_id, reason, fact_key, recorded_at
       from warranty.grant_cancellations
      where grant_id = any($1::text[])`,
    [ids],
  );
  const grouped = new Map<string, GrantLifecycleProjection>();
  const ensure = (grantId: string): GrantLifecycleProjection => {
    let lifecycle = grouped.get(grantId);
    if (lifecycle === undefined) {
      lifecycle = { activations: [], dateCorrections: [], cancellation: null };
      grouped.set(grantId, lifecycle);
    }
    return lifecycle;
  };
  for (const row of activations.rows) {
    const lifecycle = ensure(row.grant_id);
    (lifecycle.activations as unknown as unknown[]).push({
      id: row.id,
      trigger: row.trigger_kind,
      ...(row.starts_at !== null
        ? { startsAt: dateFromValue(row.starts_at, "grant_activations.starts_at", row.id) }
        : {}),
      ...(row.pending_reason !== null ? { pendingReason: row.pending_reason } : {}),
      factKey: row.fact_key,
      ...(row.actor_id !== null ? { actorId: row.actor_id } : {}),
      ...(row.reason !== null ? { reason: row.reason } : {}),
      recordedAt: dateFromValue(row.recorded_at, "grant_activations.recorded_at", row.id),
    } as GrantLifecycleProjection["activations"][number]);
  }
  for (const row of corrections.rows) {
    const lifecycle = ensure(row.grant_id);
    (lifecycle.dateCorrections as unknown as unknown[]).push({
      id: row.id,
      ...(row.previous_starts_at !== null
        ? {
            previousStartsAt: dateFromValue(
              row.previous_starts_at,
              "grant_date_corrections.previous_starts_at",
              row.id,
            ),
          }
        : {}),
      ...(row.previous_ends_at !== null
        ? {
            previousEndsAt: dateFromValue(
              row.previous_ends_at,
              "grant_date_corrections.previous_ends_at",
              row.id,
            ),
          }
        : {}),
      newStartsAt: dateFromValue(row.new_starts_at, "grant_date_corrections.new_starts_at", row.id),
      newEndsAt: dateFromValue(row.new_ends_at, "grant_date_corrections.new_ends_at", row.id),
      actorId: row.actor_id,
      reason: row.reason,
      factKey: row.fact_key,
      recordedAt: dateFromValue(row.recorded_at, "grant_date_corrections.recorded_at", row.id),
    } as GrantLifecycleProjection["dateCorrections"][number]);
  }
  for (const row of cancellations.rows) {
    const lifecycle = ensure(row.grant_id);
    (lifecycle as { cancellation: GrantLifecycleProjection["cancellation"] }).cancellation = {
      id: row.id,
      actorId: row.actor_id,
      reason: row.reason,
      factKey: row.fact_key,
      recordedAt: dateFromValue(row.recorded_at, "grant_cancellations.recorded_at", row.id),
    };
  }
  return grouped;
}

async function loadSlices(
  client: PoolClient,
  ids: readonly string[],
): Promise<Map<string, readonly ProjectedSlice[]>> {
  const grouped = new Map<string, ProjectedSlice[]>();
  const result = await client.query<SliceRow>(
    `select grant_id, fact_id, quantity, unit_id, occurred_at, recorded_at
       from warranty.grant_invoice_slices
      where grant_id = any($1::text[])
      order by grant_id, recorded_at asc, fact_id collate "C" asc`,
    [ids],
  );
  for (const row of result.rows) {
    const slice: ProjectedSlice = {
      factId: row.fact_id,
      ...(row.quantity !== null ? { quantity: row.quantity } : {}),
      ...(row.unit_id !== null ? { unitId: row.unit_id } : {}),
      occurredAt: dateFromValue(row.occurred_at, "grant_invoice_slices.occurred_at", row.fact_id),
      recordedAt: dateFromValue(row.recorded_at, "grant_invoice_slices.recorded_at", row.fact_id),
    };
    const list = grouped.get(row.grant_id);
    if (list === undefined) grouped.set(row.grant_id, [slice]);
    else list.push(slice);
  }
  return grouped;
}

async function loadReservations(
  client: PoolClient,
  ids: readonly string[],
): Promise<Map<string, readonly ProjectedReservation[]>> {
  const grouped = new Map<string, ProjectedReservation[]>();
  const result = await client.query<ReservationRow>(
    `select grant_id, claim_id, revision, line_id, quantity, executed_baseline, status,
            created_at, released_at
       from warranty.grant_coverage_reservations
      where grant_id = any($1::text[])
      order by grant_id, claim_id collate "C" asc, revision asc, line_id collate "C" asc`,
    [ids],
  );
  for (const row of result.rows) {
    const reservation: ProjectedReservation = {
      claimId: row.claim_id,
      revision: row.revision,
      lineId: row.line_id,
      quantity: row.quantity,
      executedBaseline: row.executed_baseline,
      status:
        row.status === "active" || row.status === "released" || row.status === "consumed"
          ? row.status
          : "active",
      createdAt: dateFromValue(
        row.created_at,
        "grant_coverage_reservations.created_at",
        `${row.claim_id}:${row.line_id}`,
      ),
      ...(row.released_at !== null
        ? {
            releasedAt: dateFromValue(
              row.released_at,
              "grant_coverage_reservations.released_at",
              `${row.claim_id}:${row.line_id}`,
            ),
          }
        : {}),
    };
    const list = grouped.get(row.grant_id);
    if (list === undefined) grouped.set(row.grant_id, [reservation]);
    else list.push(reservation);
  }
  return grouped;
}

async function loadExecutions(
  client: PoolClient,
  ids: readonly string[],
): Promise<Map<string, readonly ProjectedExecution[]>> {
  const grouped = new Map<string, ProjectedExecution[]>();
  const result = await client.query<ExecutionRow>(
    `select grant_id, claim_id, line_id, effect, quantity, occurred_at, recorded_at
       from warranty.claim_executions
      where grant_id = any($1::text[])
      order by grant_id, recorded_at asc, id collate "C" asc`,
    [ids],
  );
  for (const row of result.rows) {
    const execution: ProjectedExecution = {
      grantId: row.grant_id,
      claimId: row.claim_id,
      lineId: row.line_id,
      effect: row.effect as ProjectedExecution["effect"],
      quantity: row.quantity,
      occurredAt: dateFromValue(row.occurred_at, "claim_executions.occurred_at", row.claim_id),
      recordedAt: dateFromValue(row.recorded_at, "claim_executions.recorded_at", row.claim_id),
    };
    const list = grouped.get(row.grant_id);
    if (list === undefined) grouped.set(row.grant_id, [execution]);
    else list.push(execution);
  }
  return grouped;
}

async function listClaims(
  client: PoolClient,
  filterInput: Parameters<WarrantyReadModel["listClaims"]>[0],
): Promise<CursorPage<ClaimDto>> {
  const { filter, window } = prepareListClaimsQuery(filterInput);
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (filter.grantId !== undefined) {
    values.push(filter.grantId);
    conditions.push(`c.grant_id = $${values.length}`);
  }
  if (filter.status !== undefined) {
    values.push(filter.status);
    conditions.push(`c.status = $${values.length}`);
  }
  if (filter.counterpartyId !== undefined) {
    values.push(filter.counterpartyId);
    conditions.push(`c.counterparty_id = $${values.length}`);
  }
  if (filter.relatedClaimId !== undefined) {
    values.push(filter.relatedClaimId);
    conditions.push(`c.related_claim_id = $${values.length}`);
  }
  if (filter.openedAtFrom !== undefined) {
    values.push(filter.openedAtFrom);
    conditions.push(`c.opened_at >= $${values.length}::timestamptz`);
  }
  if (filter.openedAtTo !== undefined) {
    values.push(filter.openedAtTo);
    conditions.push(`c.opened_at <= $${values.length}::timestamptz`);
  }
  const baseWhere = conditions.length === 0 ? "" : ` where ${conditions.join(" and ")}`;
  let total: number | undefined;
  if (window.includeTotal) {
    const counted = await client.query<{ readonly count: number }>(
      `select count(*)::int as count from warranty.claims c${baseWhere}`,
      values,
    );
    total = counted.rows[0]?.count ?? 0;
  }
  const pageConditions = [...conditions];
  const pageValues = [...values];
  if (window.after !== null) {
    pageValues.push(window.after.keys[0] ?? "");
    const dateIndex = pageValues.length;
    pageValues.push(window.after.id);
    const idIndex = pageValues.length;
    pageConditions.push(
      `(c.opened_at > $${dateIndex}::timestamptz ` +
        `or (c.opened_at = $${dateIndex}::timestamptz and c.id collate "C" > $${idIndex}))`,
    );
  }
  const where = pageConditions.length === 0 ? "" : ` where ${pageConditions.join(" and ")}`;
  pageValues.push(window.limit + 1);
  const result = await client.query<ClaimRow>(
    `select c.id, c.grant_id, c.counterparty_id, c.quantity, c.description, c.status,
            c.actor_id, c.opened_at, c.closed_at, c.version, c.related_claim_id,
            c.authorization_reference, c.authorization_reason,
            c.authorization_evidence_document_id,
            r.current_revision as current_resolution_revision,
            coalesce((select jsonb_agg(jsonb_build_object(
              'document_id', e.document_id, 'kind', e.kind, 'description', e.description,
              'added_at', to_char(e.added_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
              'actor_id', e.actor_id
            ) order by e.document_id collate "C")
              from warranty.claim_evidence e
             where e.claim_id = c.id and e.removed_at is null), '[]'::jsonb) as evidence_json,
            coalesce((select jsonb_agg(jsonb_build_object(
              'previous_status', t.previous_status, 'new_status', t.new_status,
              'at', to_char(t.recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
              'actor_id', t.actor_id, 'reason', t.reason,
              'authorization_reference', t.authorization_reference,
              'authorization_reason', t.authorization_reason,
              'authorization_evidence_document_id', t.authorization_evidence_document_id
            ) order by t.version asc)
              from warranty.claim_transitions t
             where t.claim_id = c.id), '[]'::jsonb) as transitions_json
       from warranty.claims c
       left join warranty.claim_resolutions r on r.claim_id = c.id
       ${where}
      order by c.opened_at asc, c.id collate "C" asc
      limit $${pageValues.length}`,
    pageValues,
  );
  const entries = result.rows.map((row) => {
    const item = claimRowToDto(row);
    return {
      item,
      keys: [dateFromValue(row.opened_at, "claims.opened_at", row.id).toISOString()],
      id: row.id,
    };
  });
  return cursorPageFromEntries(window, entries, total);
}

function policyRowToDto(row: PolicyRow): PolicyDto {
  const coverage = parseCoverage(row.coverage, "policy", row.id);
  const termLength = parsePositiveInt(row.term_length, "policies.term_length", row.id);
  return {
    id: row.id,
    name: row.name,
    ...(row.description !== null ? { description: row.description } : {}),
    direction: row.direction as PolicyDto["direction"],
    startsOn: row.starts_on as PolicyDto["startsOn"],
    term: { length: termLength, unit: row.term_unit as PolicyDto["term"]["unit"] },
    coverage,
    replacementPolicy: row.replacement_policy as PolicyDto["replacementPolicy"],
    active: row.active,
    version: row.version,
  };
}

function grantProjectionFromRow(
  row: GrantRow,
  evidenceRows: readonly EvidenceRow[],
): GrantProjection {
  const physicalReferences = parsePhysicalReferences(row.physical_references, row.id);
  const snapshot = parseSnapshot(row.snapshot, row.id);
  return {
    id: row.id,
    direction: row.direction as GrantProjection["direction"],
    subject: {
      kind: row.subject_kind === "unit" ? "unit" : "quantity",
      sellableId: row.sellable_id,
      quantity: row.quantity,
      ...(row.unit_id !== null ? { unitId: row.unit_id } : {}),
      physicalReferences,
    },
    counterpartyId: row.counterparty_id,
    snapshot,
    origin: row.origin as GrantProjection["origin"],
    recordedAt: dateFromValue(row.recorded_at, "grants.recorded_at", row.id),
    ...(row.occurred_at !== null
      ? { occurredAt: dateFromValue(row.occurred_at, "grants.occurred_at", row.id) }
      : {}),
    ...(row.starts_at !== null
      ? { startsAt: dateFromValue(row.starts_at, "grants.starts_at", row.id) }
      : {}),
    ...(row.ends_at !== null
      ? { endsAt: dateFromValue(row.ends_at, "grants.ends_at", row.id) }
      : {}),
    startsOn: row.starts_on as GrantProjection["startsOn"],
    ...(row.producer !== null
      ? {
          sourceFact: {
            producer: row.producer,
            factKind: requireText(row.fact_kind, "grants.fact_kind", row.id),
            factId: requireText(row.fact_id, "grants.fact_id", row.id),
            ...(row.source_document_id !== null
              ? { sourceDocumentId: row.source_document_id }
              : {}),
            ...(row.source_line_id !== null ? { sourceLineId: row.source_line_id } : {}),
            ...(row.source_unit_id !== null ? { unitId: row.source_unit_id } : {}),
          },
        }
      : {}),
    ...(row.actor_id !== null ? { actorId: row.actor_id } : {}),
    ...(row.reason !== null ? { reason: row.reason } : {}),
    ...(row.historical_state !== null
      ? {
          historicalState: row.historical_state as NonNullable<GrantProjection["historicalState"]>,
        }
      : {}),
    historicalFactVerified: row.historical_fact_verified,
    evidence: evidenceRows.map((evidence) => ({
      documentId: evidence.document_id,
      kind: evidence.kind as GrantProjection["evidence"][number]["kind"],
      ...(evidence.description !== null ? { description: evidence.description } : {}),
      addedAt: dateFromValue(evidence.added_at, "grant_evidence.added_at", evidence.document_id),
      actorId: evidence.actor_id,
    })),
    ...(row.replacement_provenance !== null && row.replacement_provenance !== undefined
      ? { replacementProvenance: parseProvenance(row.replacement_provenance, row.id) }
      : {}),
  };
}

function parseSnapshot(value: unknown, id: string): GrantProjection["snapshot"] {
  const record = asRecord(value, "grants.snapshot", id);
  const term = asRecord(record.term, "grants.snapshot.term", id);
  const coverage = asRecord(record.coverage, "grants.snapshot.coverage", id);
  return {
    ...(typeof record.policyId === "string" ? { policyId: record.policyId } : {}),
    ...(typeof record.policyVersion === "number" ? { policyVersion: record.policyVersion } : {}),
    schemaVersion: requirePositiveInt(record.schemaVersion, "snapshot.schemaVersion", id),
    name: requireText(record.name, "snapshot.name", id),
    ...(typeof record.description === "string" ? { description: record.description } : {}),
    direction: requireText(
      record.direction,
      "snapshot.direction",
      id,
    ) as GrantProjection["direction"],
    startsOn: requireText(record.startsOn, "snapshot.startsOn", id) as GrantProjection["startsOn"],
    term: {
      length: requirePositiveInt(term.length, "snapshot.term.length", id),
      unit: requireText(
        term.unit,
        "snapshot.term.unit",
        id,
      ) as GrantProjection["snapshot"]["term"]["unit"],
    },
    coverage: {
      description: requireText(coverage.description, "snapshot.coverage.description", id),
      inclusions: requireStringList(coverage.inclusions, "snapshot.coverage.inclusions", id),
      exclusions: requireStringList(coverage.exclusions, "snapshot.coverage.exclusions", id),
    },
    replacementPolicy: requireText(
      record.replacementPolicy,
      "snapshot.replacementPolicy",
      id,
    ) as GrantProjection["snapshot"]["replacementPolicy"],
    tracking: requireText(
      record.tracking,
      "snapshot.tracking",
      id,
    ) as GrantProjection["snapshot"]["tracking"],
    ...(typeof record.customActorId === "string" ? { customActorId: record.customActorId } : {}),
    ...(typeof record.customReason === "string" ? { customReason: record.customReason } : {}),
  };
}

function parseProvenance(
  value: unknown,
  id: string,
): NonNullable<GrantProjection["replacementProvenance"]> {
  const record = asRecord(value, "grants.replacement_provenance", id);
  const reference = asRecord(record.reference, "grants.replacement_provenance.reference", id);
  return {
    previousGrantId: requireText(record.previousGrantId, "provenance.previousGrantId", id),
    claimId: requireText(record.claimId, "provenance.claimId", id),
    resolutionRevision: requirePositiveInt(
      record.resolutionRevision,
      "provenance.resolutionRevision",
      id,
    ),
    lineId: requireText(record.lineId, "provenance.lineId", id),
    executionId: requireText(record.executionId, "provenance.executionId", id),
    transferId: requireText(record.transferId, "provenance.transferId", id),
    effectiveAt: dateFromValue(record.effectiveAt as Date | string, "provenance.effectiveAt", id),
    reference: {
      source: requireText(reference.source, "provenance.reference.source", id),
      resourceType: requireText(reference.resourceType, "provenance.reference.resourceType", id),
      resourceId: requireText(reference.resourceId, "provenance.reference.resourceId", id),
    },
  };
}

function parsePhysicalReferences(
  value: unknown,
  id: string,
): readonly { readonly type: string; readonly value: string }[] {
  if (!Array.isArray(value)) {
    throw WarrantyPostgresError.invalidRow(`grant ${id} physical_references must be an array`);
  }
  return value.map((item) => {
    const record = asRecord(item, "grants.physical_references", id);
    return {
      type: requireText(record.type, "physicalReference.type", id),
      value: requireText(record.value, "physicalReference.value", id),
    };
  });
}

function parseCoverage(value: unknown, label: string, id: string): PolicyDto["coverage"] {
  const record = asRecord(value, `${label}.coverage`, id);
  return {
    description: requireText(record.description, `${label}.coverage.description`, id),
    inclusions: requireStringList(record.inclusions, `${label}.coverage.inclusions`, id),
    exclusions: requireStringList(record.exclusions, `${label}.coverage.exclusions`, id),
  };
}

function claimRowToDto(row: ClaimRow): ClaimDto {
  const evidenceValue = parseJsonValue(row.evidence_json, "claims.evidence_json", row.id);
  const transitionsValue = parseJsonValue(row.transitions_json, "claims.transitions_json", row.id);
  const evidence = arrayValue(evidenceValue, "claims.evidence_json", row.id).map((entry) => {
    const record = asRecord(entry, "claims.evidence_json entry", row.id);
    return {
      documentId: requireText(record.document_id, "claim evidence document_id", row.id),
      kind: requireText(record.kind, "claim evidence kind", row.id) as NonNullable<
        ClaimDto["evidence"][number]["kind"]
      >,
      ...(typeof record.description === "string" ? { description: record.description } : {}),
      addedAt: requireText(record.added_at, "claim evidence added_at", row.id),
      actorId: requireText(record.actor_id, "claim evidence actor_id", row.id),
    };
  });
  const history = arrayValue(transitionsValue, "claims.transitions_json", row.id).map((entry) => {
    const record = asRecord(entry, "claims.transitions_json entry", row.id);
    const authorizationReference =
      typeof record.authorization_reference === "string" ? record.authorization_reference : null;
    const authorizationReason =
      typeof record.authorization_reason === "string" ? record.authorization_reason : null;
    const authorizationDocumentId =
      typeof record.authorization_evidence_document_id === "string"
        ? record.authorization_evidence_document_id
        : null;
    return {
      previousStatus: requireText(
        record.previous_status,
        "claim transition previous_status",
        row.id,
      ) as ClaimStatus,
      newStatus: requireText(
        record.new_status,
        "claim transition new_status",
        row.id,
      ) as ClaimStatus,
      at: requireText(record.at, "claim transition at", row.id),
      actorId: requireText(record.actor_id, "claim transition actor_id", row.id),
      ...(typeof record.reason === "string" ? { reason: record.reason } : {}),
      ...(authorizationReference !== null &&
      authorizationReason !== null &&
      authorizationDocumentId !== null
        ? {
            externalAuthorization: {
              reference: authorizationReference,
              reason: authorizationReason,
              evidenceDocumentId: authorizationDocumentId,
            },
          }
        : {}),
    };
  });
  const authorization =
    row.authorization_reference !== null &&
    row.authorization_reason !== null &&
    row.authorization_evidence_document_id !== null
      ? {
          reference: row.authorization_reference,
          reason: row.authorization_reason,
          evidenceDocumentId: row.authorization_evidence_document_id,
        }
      : undefined;
  return {
    id: row.id,
    grantId: row.grant_id,
    counterpartyId: row.counterparty_id,
    quantity: row.quantity,
    description: row.description,
    evidence,
    status: row.status as ClaimStatus,
    actorId: row.actor_id,
    openedAt: dateFromValue(row.opened_at, "claims.opened_at", row.id).toISOString(),
    ...(row.closed_at !== null
      ? { closedAt: dateFromValue(row.closed_at, "claims.closed_at", row.id).toISOString() }
      : {}),
    version: row.version,
    history,
    ...(row.related_claim_id !== null ? { relatedClaimId: row.related_claim_id } : {}),
    ...(authorization !== undefined ? { externalAuthorization: authorization } : {}),
    ...(row.current_resolution_revision !== null
      ? { currentResolutionRevision: row.current_resolution_revision }
      : {}),
  };
}

function parseJsonValue(value: unknown, field: string, id: string): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch (error) {
    throw WarrantyPostgresError.invalidRow(`invalid ${field} for ${id}`, { cause: error });
  }
}

function arrayValue(value: unknown, field: string, id: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw WarrantyPostgresError.invalidRow(`${field} for ${id} must be an array`);
  }
  return value;
}

function asRecord(value: unknown, field: string, id: string): Record<string, unknown> {
  const parsed = parseJsonValue(value, field, id);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw WarrantyPostgresError.invalidRow(`${field} for ${id} must be an object`);
  }
  return parsed as Record<string, unknown>;
}

function requireText(value: unknown, field: string, id: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw WarrantyPostgresError.invalidRow(`${field} for ${id} must be a non-empty string`);
  }
  return value;
}

function requireStringList(value: unknown, field: string, id: string): readonly string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw WarrantyPostgresError.invalidRow(`${field} for ${id} must be a string array`);
  }
  return value as string[];
}

function requirePositiveInt(value: unknown, field: string, id: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw WarrantyPostgresError.invalidRow(`${field} for ${id} must be a positive integer`);
  }
  return value;
}

function parsePositiveInt(value: string, field: string, id: string): number {
  if (!/^[0-9]+$/.test(value)) {
    throw WarrantyPostgresError.invalidRow(`${field} for ${id} must be an integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw WarrantyPostgresError.invalidRow(`${field} for ${id} must be a positive integer`);
  }
  return parsed;
}

function dateFromValue(value: Date | string, field: string, id: string): Date {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw WarrantyPostgresError.invalidRow(`${field} for ${id} must be a valid instant`);
  }
  return date;
}

function toDate(value: Date | string, field: string, id: string): Date {
  return dateFromValue(value, field, id);
}

function compareOrderTuple(
  leftDateIso: string,
  leftId: string,
  rightDateIso: string,
  rightId: string,
): number {
  const difference = new Date(leftDateIso).getTime() - new Date(rightDateIso).getTime();
  if (difference !== 0) return difference;
  return compareUtf8(leftId, rightId);
}

export type { GrantDto, GrantCoverageDto };
