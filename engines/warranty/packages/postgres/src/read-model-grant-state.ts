import type {
  CursorPosition,
  GrantStatus,
  NormalizedGrantSearchFilter,
} from "@pazos-dev/warranty-core/internal";

export type GrantStateMatch =
  | { readonly kind: "status"; readonly status: GrantStatus }
  | { readonly kind: "expiring"; readonly from: string; readonly to: string };

export interface GrantStatePageQueryInput {
  readonly filter: NormalizedGrantSearchFilter;
  readonly at: string;
  readonly match: GrantStateMatch;
  readonly after: CursorPosition | null;
  readonly limit: number;
  readonly includeTotal: boolean;
}

export interface BuiltSql {
  readonly text: string;
  readonly values: unknown[];
}

/**
 * Agrega las condiciones de busqueda segura de grants usando el binder recibido.
 * Se comparte entre la consulta simple (sin status) y el pushdown SQL de estado.
 */
export function appendGrantSearchConditions(
  filter: NormalizedGrantSearchFilter,
  conditions: string[],
  bind: (value: unknown) => string,
): void {
  const add = (sql: string, value: unknown): void => {
    conditions.push(sql.replace("$?", bind(value)));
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
    const type = bind(filter.physicalReference.type);
    const value = bind(filter.physicalReference.value);
    conditions.push(
      `exists (select 1 from jsonb_array_elements(g.physical_references) elem ` +
        `where elem->>'type' = ${type} and elem->>'value' = ${value})`,
    );
  }
}

function rareStatusCandidateCondition(
  status: GrantStatus,
  atSql: string,
): string | null {
  if (status === "cancelled") {
    // Las importaciones historicas anuladas tambien resuelven cancelled sin hecho de cancelacion.
    return (
      `(g.historical_state = 'annulled' or exists (
        select 1 from warranty.grant_cancellations c
         where c.grant_id = g.id and c.recorded_at <= ${atSql}))`
    );
  }
  if (status === "replaced") {
    // Necesario: replaced exige transferencia efectiva acumulada > 0.
    return (
      `exists (
        select 1 from warranty.claim_executions e
         where e.grant_id = g.id and e.effect = 'transfer'
           and greatest(e.occurred_at, e.recorded_at) <= ${atSql})`
    );
  }
  if (status === "terminated") {
    // Necesario: terminated exige terminacion efectiva acumulada > 0.
    return (
      `exists (
        select 1 from warranty.claim_executions e
         where e.grant_id = g.id and e.effect = 'terminate'
           and greatest(e.occurred_at, e.recorded_at) <= ${atSql})`
    );
  }
  return null;
}

/**
 * SQL de estado derivado de grants para empujar filtros status/vigencia a PostgreSQL.
 *
 * El calculo replica exactamente las reglas de `resolveProjectedCoverageState` y `deriveBaseState`
 * de la proyeccion de dominio (eventos de ciclo de vida, slices de factura, reemplazos,
 * cancelaciones, ejecuciones y saldo efectivo) para poder contar y paginar sin cargar todos los
 * hechos al proceso Node. Las pruebas de paridad memoria/PostgreSQL fijan la equivalencia; este
 * modulo no inventa reglas nuevas.
 */
export function buildGrantStatePageQuery(input: GrantStatePageQueryInput): BuiltSql {
  const values: unknown[] = [];
  const bind = (value: unknown): string => {
    values.push(value);
    return `$${String(values.length)}`;
  };
  const atSql = `${bind(input.at)}::timestamptz`;
  const searchConditions: string[] = [];
  appendGrantSearchConditions(input.filter, searchConditions, bind);
  const rareCondition =
    input.match.kind === "status"
      ? rareStatusCandidateCondition(input.match.status, atSql)
      : null;
  if (rareCondition !== null) searchConditions.push(rareCondition);
  const filteredWhere =
    searchConditions.length === 0 ? "" : `\n   where ${searchConditions.join(" and ")}`;
  const filteredCte = `filtered as (
  select g.id, g.recorded_at
    from warranty.grants g${filteredWhere}
)`;

  const matchSql =
    input.match.kind === "status"
      ? `r.status = ${bind(input.match.status)}`
      : `r.status not in ('cancelled', 'terminated', 'replaced') ` +
        `and r.base_ends_at is not null ` +
        `and r.base_ends_at >= ${bind(input.match.from)}::timestamptz ` +
        `and r.base_ends_at <= ${bind(input.match.to)}::timestamptz`;

  const pageConditions = [matchSql];
  if (input.after !== null) {
    const dateSql = `${bind(input.after.keys[0] ?? "")}::timestamptz`;
    const idSql = bind(input.after.id);
    pageConditions.push(
      `(r.recorded_at > ${dateSql} or (r.recorded_at = ${dateSql} and r.id collate "C" > ${idSql}))`,
    );
  }
  const limitSql = bind(input.limit);
  const totalSelect = input.includeTotal
    ? `(select count(*)::int from resolved r where ${matchSql}) as total,\n  `
    : "";

  const termEnd = (startExpr: string, snapshotExpr: string): string =>
    `(case ${snapshotExpr}->'term'->>'unit' ` +
    `when 'day' then ((${startExpr} at time zone 'UTC') + ` +
    `make_interval(days => (${snapshotExpr}->'term'->>'length')::integer)) at time zone 'UTC' ` +
    `when 'month' then ((${startExpr} at time zone 'UTC') + ` +
    `make_interval(months => (${snapshotExpr}->'term'->>'length')::integer)) at time zone 'UTC' ` +
    `when 'year' then ((${startExpr} at time zone 'UTC') + ` +
    `make_interval(months => ((${snapshotExpr}->'term'->>'length')::integer * 12))) at time zone 'UTC' ` +
    `end)`;

  const activationEnd = termEnd("a.starts_at", "g.snapshot");
  const sliceEnd = (startExpr: string): string => termEnd(startExpr, "g.snapshot");
  const correctionActive = (alias: string): string =>
    `case when ${alias}.grant_id is not null then (${atSql} >= ${alias}.new_starts_at ` +
    `and ${atSql} < ${alias}.new_ends_at) else null end`;

  const text = `with ${filteredCte},
event_rows as (
  select c.grant_id, c.id, c.recorded_at, 0 as event_rank,
         c.new_starts_at, c.new_ends_at, true as sets_dates,
         null::text as pending_reason, true as is_correction
    from warranty.grant_date_corrections c
    join filtered f on f.id = c.grant_id
   where c.recorded_at <= ${atSql}
  union all
  select a.grant_id, a.id, a.recorded_at, 1 as event_rank,
         a.starts_at as new_starts_at,
         case when a.starts_at is null then null else ${activationEnd} end as new_ends_at,
         a.starts_at is not null as sets_dates,
         a.pending_reason,
         false as is_correction
    from warranty.grant_activations a
    join filtered f on f.id = a.grant_id
    join warranty.grants g on g.id = f.id
   where a.recorded_at <= ${atSql}
),
latest_date_event as (
  select distinct on (grant_id) grant_id, new_starts_at, new_ends_at
    from event_rows
   where sets_dates
   order by grant_id, recorded_at desc, event_rank desc, id collate "C" desc
),
latest_correction as (
  select distinct on (grant_id) grant_id, new_starts_at, new_ends_at
    from event_rows
   where is_correction
   order by grant_id, recorded_at desc, id collate "C" desc
),
corrections_present as (
  select grant_id from event_rows where is_correction group by grant_id
),
cancellation as (
  select c.grant_id
    from warranty.grant_cancellations c
    join filtered f on f.id = c.grant_id
   where c.recorded_at <= ${atSql}
),
slice_totals as (
  select s.grant_id,
         count(*) as known_slices,
         min(s.occurred_at) as earliest_start,
         max(${sliceEnd("s.occurred_at")}) as latest_end,
         bool_or(s.occurred_at <= ${atSql} and ${atSql} < ${sliceEnd("s.occurred_at")}) as has_active_slice,
         coalesce(sum(s.quantity::numeric) filter (
           where s.quantity is not null
             and s.occurred_at <= ${atSql}
             and coalesce(${correctionActive("lc")}, ${atSql} < ${sliceEnd("s.occurred_at")})
         ), 0::numeric) as available_quantity,
         bool_or(s.unit_id is not null and s.occurred_at <= ${atSql}) as unit_invoiced,
         bool_or(s.unit_id is not null
           and s.occurred_at <= ${atSql}
           and coalesce(${correctionActive("lc")}, ${atSql} < ${sliceEnd("s.occurred_at")})) as unit_active
    from warranty.grant_invoice_slices s
    join filtered f on f.id = s.grant_id
    join warranty.grants g on g.id = f.id
    left join latest_correction lc on lc.grant_id = f.id
   where s.recorded_at <= ${atSql}
   group by s.grant_id
),
execution_totals as (
  select e.grant_id,
         coalesce(sum(case when e.effect = 'transfer' then e.quantity::numeric else 0 end)
           filter (where greatest(e.occurred_at, e.recorded_at) <= ${atSql}), 0::numeric) as transferred,
         coalesce(sum(case when e.effect = 'terminate' then e.quantity::numeric else 0 end)
           filter (where greatest(e.occurred_at, e.recorded_at) <= ${atSql}), 0::numeric) as terminated
    from warranty.claim_executions e
    join filtered f on f.id = e.grant_id
   group by e.grant_id
),
state_inputs as (
  select f.id, f.recorded_at,
         g.starts_on, g.origin, g.subject_kind, g.quantity, g.historical_state,
         (g.replacement_provenance->>'effectiveAt')::timestamptz as effective_at,
         coalesce(lde.new_starts_at, g.starts_at) as eff_starts_at,
         coalesce(lde.new_ends_at, g.ends_at) as eff_ends_at,
         (c.grant_id is not null) as has_cancellation,
         (cp.grant_id is not null) as has_correction,
         coalesce(st.known_slices, 0) as known_slices,
         st.earliest_start, st.latest_end, st.has_active_slice,
         coalesce(st.available_quantity, 0::numeric) as available_quantity,
         coalesce(st.unit_invoiced, false) as unit_invoiced,
         coalesce(st.unit_active, false) as unit_active,
         coalesce(et.transferred, 0::numeric) as transferred,
         coalesce(et.terminated, 0::numeric) as terminated
    from filtered f
    join warranty.grants g on g.id = f.id
    left join latest_date_event lde on lde.grant_id = f.id
    left join corrections_present cp on cp.grant_id = f.id
    left join cancellation c on c.grant_id = f.id
    left join slice_totals st on st.grant_id = f.id
    left join execution_totals et on et.grant_id = f.id
),
initial_state as (
  select si.id, si.recorded_at, si.starts_on, si.origin, si.subject_kind, si.quantity,
         si.historical_state, si.effective_at, si.eff_starts_at, si.eff_ends_at,
         si.has_correction, si.known_slices, si.earliest_start, si.latest_end,
         si.has_active_slice, si.available_quantity, si.unit_invoiced, si.unit_active,
         si.transferred, si.terminated,
         case
           when si.has_cancellation then 'cancelled'
           when si.historical_state = 'annulled' then 'cancelled'
           when si.historical_state = 'expired' and not si.has_correction then 'expired'
           when si.eff_starts_at is null or si.eff_ends_at is null then 'pending'
           when ${atSql} < si.eff_starts_at then 'pending'
           when ${atSql} < si.eff_ends_at then 'active'
           else 'expired'
         end as initial_status
    from state_inputs si
),
base_state as (
  select i.id, i.recorded_at, i.origin, i.starts_on, i.subject_kind, i.quantity,
         i.available_quantity, i.unit_invoiced, i.unit_active, i.transferred, i.terminated,
    case
      when i.origin = 'replacement'
           and i.initial_status <> 'cancelled'
           and not (i.historical_state = 'expired' and i.initial_status = 'expired')
           and i.eff_starts_at is not null and i.eff_ends_at is not null
        then
          case
            when i.eff_ends_at <= greatest(i.eff_starts_at, i.effective_at)
              then 'expired'
            when ${atSql} < greatest(i.eff_starts_at, i.effective_at)
              then 'pending'
            when ${atSql} < i.eff_ends_at then 'active'
            else 'expired'
          end
      when i.origin <> 'replacement' and i.starts_on = 'invoice'
           and i.initial_status <> 'cancelled'
           and i.historical_state is null
           and not i.has_correction
           and i.known_slices > 0
        then
          case
            when ${atSql} < i.earliest_start then 'pending'
            when i.has_active_slice then 'active'
            when ${atSql} >= i.latest_end then 'expired'
            else 'pending'
          end
      else i.initial_status
    end as base_status,
    case
      when i.origin = 'replacement'
           and i.initial_status <> 'cancelled'
           and not (i.historical_state = 'expired' and i.initial_status = 'expired')
           and i.eff_starts_at is not null and i.eff_ends_at is not null
        then i.eff_ends_at
      when i.origin <> 'replacement' and i.starts_on = 'invoice'
           and i.initial_status <> 'cancelled'
           and i.historical_state is null
           and not i.has_correction
           and i.known_slices > 0
        then i.latest_end
      else i.eff_ends_at
    end as base_ends_at
    from initial_state i
),
balance_state as (
  select b.id, b.recorded_at, b.base_status, b.base_ends_at, b.transferred, b.terminated,
    case
      when b.origin = 'replacement' then
        case when b.base_status = 'active' then b.quantity::numeric else 0::numeric end
      when b.starts_on <> 'invoice' then b.quantity::numeric
      when b.subject_kind = 'unit' then
        case when b.unit_invoiced and b.unit_active then b.quantity::numeric else 0::numeric end
      else b.available_quantity
    end as base_available
    from base_state b
),
resolved as (
  select b.id, b.recorded_at, b.base_ends_at,
    case
      when b.base_status <> 'active' then b.base_status
      when b.base_available <= 0 then b.base_status
      when (b.transferred + b.terminated) < b.base_available then b.base_status
      when b.transferred > 0 then 'replaced'
      else 'terminated'
    end as status
    from balance_state b
)
select ${totalSelect}coalesce((
  select jsonb_agg(page_row.id order by page_row.recorded_at asc, page_row.id collate "C" asc)
    from (
      select r.id, r.recorded_at
        from resolved r
       where ${pageConditions.join(" and ")}
       order by r.recorded_at asc, r.id collate "C" asc
       limit ${limitSql}
    ) page_row
), '[]'::jsonb) as page_ids`;
  return { text, values };
}
