-- 0015 · Cobertura efectiva de sucesoras por reemplazo: fechas contractuales reales,
-- instante efectivo persistido en la procedencia y validaciones de periodo alineadas a DW5.
--
-- La migracion normaliza transferencias/sucesoras existentes creadas con el contrato previo
-- (startsAt efectivo) al contrato contractual real y agrega effectiveAt a la procedencia antes
-- de endurecer el check de forma y el trigger de consistencia.

alter table warranty.claim_coverage_transfers
  drop constraint claim_coverage_transfers_period_check;
alter table warranty.grants
  drop constraint grants_replacement_provenance_shape_check;

alter table warranty.grants disable trigger grants_immutable;
alter table warranty.claim_coverage_transfers disable trigger claim_coverage_transfers_immutable;

update warranty.grants g
   set replacement_provenance = g.replacement_provenance || jsonb_build_object(
         'effectiveAt',
         to_char(
           greatest(t.occurred_at, t.recorded_at) at time zone 'UTC',
           'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
         )
       )
  from warranty.claim_coverage_transfers t
 where t.company_id = g.company_id
   and t.successor_grant_id = g.id
   and g.origin = 'replacement'
   and g.replacement_provenance is not null
   and (g.replacement_provenance->>'effectiveAt') is null;

update warranty.claim_coverage_transfers t
   set successor_starts_at = t.occurred_at,
       successor_ends_at = case
         when t.continuity_policy = 'restart' then
           ((t.occurred_at at time zone 'UTC') + case g.snapshot->'term'->>'unit'
             when 'day' then ((g.snapshot->'term'->>'length')::integer * interval '1 day')
             when 'month' then ((g.snapshot->'term'->>'length')::integer * interval '1 month')
             when 'year' then ((g.snapshot->'term'->>'length')::integer * interval '1 year')
             else interval '0'
           end) at time zone 'UTC'
         else t.successor_ends_at
       end
  from warranty.grants g
 where g.company_id = t.company_id
   and g.id = t.successor_grant_id
   and t.continuity_policy in ('remaining', 'restart')
   and t.successor_starts_at is distinct from t.occurred_at;

update warranty.grants g
   set starts_at = t.successor_starts_at,
       ends_at = t.successor_ends_at
  from warranty.claim_coverage_transfers t
 where t.company_id = g.company_id
   and t.successor_grant_id = g.id
   and g.origin = 'replacement'
   and (
     g.starts_at is distinct from t.successor_starts_at
     or g.ends_at is distinct from t.successor_ends_at
   );

alter table warranty.grants enable trigger grants_immutable;
alter table warranty.claim_coverage_transfers enable trigger claim_coverage_transfers_immutable;

alter table warranty.grants
  add constraint grants_replacement_provenance_shape_check check (
    replacement_provenance is null
    or (
      jsonb_typeof(replacement_provenance) = 'object'
      and btrim(coalesce(replacement_provenance->>'previousGrantId', '')) <> ''
      and btrim(coalesce(replacement_provenance->>'claimId', '')) <> ''
      and (replacement_provenance->>'resolutionRevision') ~ '^[1-9][0-9]*$'
      and btrim(coalesce(replacement_provenance->>'lineId', '')) <> ''
      and btrim(coalesce(replacement_provenance->>'executionId', '')) <> ''
      and btrim(coalesce(replacement_provenance->>'transferId', '')) <> ''
      and coalesce(replacement_provenance->>'effectiveAt', '')
        ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
      and jsonb_typeof(replacement_provenance->'reference') = 'object'
      and btrim(coalesce(replacement_provenance->'reference'->>'source', '')) <> ''
      and btrim(coalesce(replacement_provenance->'reference'->>'resourceType', '')) <> ''
      and btrim(coalesce(replacement_provenance->'reference'->>'resourceId', '')) <> ''
    )
  );

alter table warranty.claim_coverage_transfers
  add constraint claim_coverage_transfers_period_check check (
    (continuity_policy = 'remaining'
      and successor_starts_at = occurred_at)
    or (
      continuity_policy = 'restart'
      and successor_starts_at = occurred_at
      and successor_ends_at > successor_starts_at
    )
    or (
      continuity_policy = 'manual'
      and successor_starts_at >= greatest(occurred_at, recorded_at)
      and successor_ends_at > successor_starts_at
      and reason is not null
      and btrim(reason) <> ''
    )
  );

create or replace function warranty.enforce_claim_coverage_transfer_consistency() returns trigger
language plpgsql as $$
declare
  source_row record;
  successor_row record;
  execution_row record;
  line_row record;
  provenance jsonb;
  already_transferred numeric;
begin
  if new.company_id is distinct from current_setting('app.company_id', true) then
    raise exception 'new row violates row-level security policy for table "claim_coverage_transfers"'
      using errcode = '42501';
  end if;
  select direction, counterparty_id, subject_kind, quantity, snapshot
    into source_row
    from warranty.grants
   where company_id = new.company_id and id = new.source_grant_id;
  if not found then
    raise exception 'coverage transfer source grant does not exist' using errcode = '23503';
  end if;

  select direction, counterparty_id, subject_kind, quantity, snapshot, origin,
         replacement_provenance, starts_at, ends_at
    into successor_row
    from warranty.grants
   where company_id = new.company_id and id = new.successor_grant_id;
  if not found then
    raise exception 'coverage transfer successor grant does not exist' using errcode = '23503';
  end if;
  if new.successor_grant_id = new.source_grant_id then
    raise exception 'coverage transfer successor grant cannot equal source grant'
      using errcode = '23514';
  end if;
  if successor_row.origin <> 'replacement' then
    raise exception 'coverage transfer successor grant must have replacement origin'
      using errcode = '23514';
  end if;
  if successor_row.direction <> source_row.direction
     or successor_row.counterparty_id <> source_row.counterparty_id
     or successor_row.subject_kind <> source_row.subject_kind
     or successor_row.snapshot is distinct from source_row.snapshot
  then
    raise exception 'coverage transfer successor grant must copy source snapshot, tracking, direction and counterparty'
      using errcode = '23514';
  end if;
  if coalesce(successor_row.snapshot->>'replacementPolicy', '') <> new.continuity_policy then
    raise exception 'coverage transfer successor snapshot continuity policy must match transfer'
      using errcode = '23514';
  end if;
  if successor_row.starts_at is distinct from new.successor_starts_at
     or successor_row.ends_at is distinct from new.successor_ends_at
  then
    raise exception 'coverage transfer successor grant dates must match transfer'
      using errcode = '23514';
  end if;
  if source_row.subject_kind = 'unit' and new.quantity::numeric <> 1 then
    raise exception 'coverage transfer unit source requires quantity 1' using errcode = '23514';
  end if;
  if new.quantity::numeric > source_row.quantity::numeric then
    raise exception 'coverage transfer quantity exceeds source grant coverage'
      using errcode = '23514';
  end if;
  if successor_row.subject_kind = 'unit' then
    if new.quantity::numeric <> 1 then
      raise exception 'coverage transfer successor subject quantity must equal transferred quantity'
        using errcode = '23514';
    end if;
  elsif successor_row.quantity::numeric <> new.quantity::numeric then
    raise exception 'coverage transfer successor subject quantity must equal transferred quantity'
      using errcode = '23514';
  end if;
  provenance := successor_row.replacement_provenance;
  if provenance is null
     or provenance->>'previousGrantId' is distinct from new.source_grant_id
     or provenance->>'claimId' is distinct from new.claim_id
     or provenance->>'resolutionRevision' is distinct from new.revision::text
     or provenance->>'lineId' is distinct from new.line_id
     or provenance->>'executionId' is distinct from new.execution_id
     or provenance->>'transferId' is distinct from new.id
     or provenance->>'effectiveAt' is distinct from to_char(
          greatest(new.occurred_at, new.recorded_at) at time zone 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
        )
     or provenance->'reference'->>'source' is distinct from new.reference_source
     or provenance->'reference'->>'resourceType' is distinct from new.reference_resource_type
     or provenance->'reference'->>'resourceId' is distinct from new.reference_resource_id
  then
    raise exception 'coverage transfer successor grant provenance does not match transfer'
      using errcode = '23514';
  end if;
  perform 1
    from warranty.grants
   where company_id = new.company_id
     and id = new.source_grant_id
     for update;
  select coalesce(sum(t.quantity::numeric), 0)
    into already_transferred
    from warranty.claim_coverage_transfers t
   where t.company_id = new.company_id
     and t.source_grant_id = new.source_grant_id
     and t.id <> new.id;
  if already_transferred + new.quantity::numeric > source_row.quantity::numeric then
    raise exception 'coverage transfer quantity exceeds source grant coverage'
      using errcode = '23514';
  end if;

  select grant_id, claim_id, revision, line_id, kind, effect, quantity,
         reference_source, reference_resource_type, reference_resource_id,
         occurred_at, recorded_at
    into execution_row
    from warranty.claim_executions
   where company_id = new.company_id and id = new.execution_id;
  if not found then
    raise exception 'coverage transfer execution does not exist' using errcode = '23503';
  end if;
  if execution_row.grant_id <> new.source_grant_id
     or execution_row.claim_id <> new.claim_id
     or execution_row.revision <> new.revision
     or execution_row.line_id <> new.line_id
     or execution_row.kind <> 'replacement'
     or execution_row.effect <> 'transfer'
     or execution_row.quantity <> new.quantity
     or execution_row.reference_source <> new.reference_source
     or execution_row.reference_resource_type <> new.reference_resource_type
     or execution_row.reference_resource_id <> new.reference_resource_id
     or execution_row.occurred_at <> new.occurred_at
     or execution_row.recorded_at <> new.recorded_at
  then
    raise exception 'coverage transfer must match its replacement execution'
      using errcode = '23514';
  end if;

  select kind, effect
    into line_row
    from warranty.claim_resolution_lines
   where company_id = new.company_id
     and claim_id = new.claim_id
     and revision = new.revision
     and line_id = new.line_id;
  if not found then
    raise exception 'coverage transfer resolution line does not exist' using errcode = '23503';
  end if;
  if line_row.kind <> 'replacement' or line_row.effect <> 'transfer' then
    raise exception 'coverage transfer resolution line must be a replacement transfer'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
