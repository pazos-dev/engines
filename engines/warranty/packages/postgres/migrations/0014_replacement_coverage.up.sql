-- 0014 · Transferencia de cobertura por reemplazo: ejecuciones replacement, transferencias
-- inmutables, procedencia de la garantia sucesora y RLS forzada por empresa.
--
-- Habilita ejecuciones de linea replacement con efecto transfer y referencia host:replacement-delivery,
-- conserva los contratos previos de repair/refund/other y sigue rechazando reject. Registra cada
-- transferencia con unicidad por sucesora, ejecucion y referencia, y valida consistencia entre la
-- ejecucion, la linea resuelta y la procedencia congelada de la garantia sucesora.

alter table warranty.claim_executions
  drop constraint claim_executions_kind_check;
alter table warranty.claim_executions
  add constraint claim_executions_kind_check check (
    kind in ('repair', 'replacement', 'refund', 'other')
  );

alter table warranty.claim_executions
  drop constraint claim_executions_effect_kind_check;
alter table warranty.claim_executions
  add constraint claim_executions_effect_kind_check check (
    (kind = 'repair' and effect = 'preserve')
    or (kind = 'replacement' and effect = 'transfer')
    or (kind in ('refund', 'other') and effect in ('preserve', 'terminate'))
  );

alter table warranty.claim_executions
  drop constraint claim_executions_reference_contract_check;
alter table warranty.claim_executions
  add constraint claim_executions_reference_contract_check check (
    (kind = 'repair' and reference_source = 'workorder'
      and reference_resource_type = 'work-order')
    or (kind = 'replacement' and reference_source = 'host'
      and reference_resource_type = 'replacement-delivery')
    or (kind = 'refund' and reference_source = 'billing'
      and reference_resource_type = 'refund-confirmation')
    or (kind = 'other' and reference_source = 'host'
      and reference_resource_type = 'evidence')
  );

create or replace function warranty.enforce_claim_execution_line_snapshot() returns trigger
language plpgsql as $$
declare
  expected_kind text;
  expected_effect text;
begin
  if new.kind not in ('repair', 'replacement', 'refund', 'other') then
    return new;
  end if;
  if not (
    (new.kind = 'repair' and new.effect = 'preserve')
    or (new.kind = 'replacement' and new.effect = 'transfer')
    or (new.kind in ('refund', 'other') and new.effect in ('preserve', 'terminate'))
  ) then
    return new;
  end if;
  select kind, effect into expected_kind, expected_effect
    from warranty.claim_resolution_lines
   where company_id = new.company_id
     and claim_id = new.claim_id
     and revision = new.revision
     and line_id = new.line_id;
  if not found then
    return new;
  end if;
  if new.kind <> expected_kind or new.effect <> expected_effect then
    raise exception 'claim execution kind and effect must match its resolution line'
      using errcode = '55000';
  end if;
  return new;
end;
$$;

alter table warranty.grants
  add column replacement_provenance jsonb,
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
      and jsonb_typeof(replacement_provenance->'reference') = 'object'
      and btrim(coalesce(replacement_provenance->'reference'->>'source', '')) <> ''
      and btrim(coalesce(replacement_provenance->'reference'->>'resourceType', '')) <> ''
      and btrim(coalesce(replacement_provenance->'reference'->>'resourceId', '')) <> ''
    )
  ),
  add constraint grants_replacement_origin_check check (
    (origin = 'replacement' and replacement_provenance is not null)
    or (origin <> 'replacement' and replacement_provenance is null)
  );

create or replace function warranty.reject_grant_mutation() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'grants are immutable' using errcode = '55000';
  end if;
  if new.company_id <> old.company_id
     or new.id <> old.id
     or new.direction <> old.direction
     or new.subject_kind <> old.subject_kind
     or new.sellable_id <> old.sellable_id
     or new.unit_id is distinct from old.unit_id
     or new.quantity <> old.quantity
     or new.physical_references is distinct from old.physical_references
     or new.counterparty_id <> old.counterparty_id
     or new.snapshot is distinct from old.snapshot
     or new.origin <> old.origin
     or new.starts_on <> old.starts_on
     or new.recorded_at <> old.recorded_at
     or new.occurred_at is distinct from old.occurred_at
     or new.starts_at is distinct from old.starts_at
     or new.ends_at is distinct from old.ends_at
     or new.historical_state is distinct from old.historical_state
     or new.historical_fact_verified is distinct from old.historical_fact_verified
     or new.producer is distinct from old.producer
     or new.fact_kind is distinct from old.fact_kind
     or new.fact_id is distinct from old.fact_id
     or new.source_document_id is distinct from old.source_document_id
     or new.source_line_id is distinct from old.source_line_id
     or new.source_unit_id is distinct from old.source_unit_id
     or new.actor_id is distinct from old.actor_id
     or new.reason is distinct from old.reason
     or new.registration_fingerprint is distinct from old.registration_fingerprint
     or new.replacement_provenance is distinct from old.replacement_provenance
  then
    raise exception 'grant immutable fields cannot change' using errcode = '55000';
  end if;
  return new;
end;
$$;

create function warranty.enforce_replacement_grant_provenance() returns trigger
language plpgsql as $$
declare
  candidate text;
  next_previous text;
  depth integer := 0;
begin
  if new.company_id is distinct from current_setting('app.company_id', true) then
    raise exception 'new row violates row-level security policy for table "grants"'
      using errcode = '42501';
  end if;
  if new.origin <> 'replacement' then
    return new;
  end if;
  if new.replacement_provenance is null then
    raise exception 'replacement grant requires replacement provenance' using errcode = '23514';
  end if;
  candidate := new.replacement_provenance->>'previousGrantId';
  if candidate is null or btrim(candidate) = '' then
    raise exception 'replacement grant provenance requires previousGrantId'
      using errcode = '23514';
  end if;
  loop
    depth := depth + 1;
    if depth > 1000 then
      raise exception 'replacement grant provenance chain is too deep' using errcode = '23514';
    end if;
    if candidate = new.id then
      raise exception 'replacement grant provenance cycle detected' using errcode = '23514';
    end if;
    select g.replacement_provenance->>'previousGrantId'
      into next_previous
      from warranty.grants g
     where g.company_id = new.company_id
       and g.id = candidate;
    if not found then
      raise exception 'replacement grant previous grant % does not exist', candidate
        using errcode = '23503';
    end if;
    if next_previous is null or btrim(next_previous) = '' then
      return new;
    end if;
    candidate := next_previous;
  end loop;
end;
$$;

create trigger grants_replacement_provenance_guard
  before insert on warranty.grants
  for each row execute function warranty.enforce_replacement_grant_provenance();

create table warranty.claim_coverage_transfers (
  company_id text not null,
  id text not null,
  source_grant_id text not null,
  successor_grant_id text not null,
  claim_id text not null,
  revision integer not null check (revision >= 1),
  line_id text not null,
  execution_id text not null,
  quantity text not null,
  occurred_at timestamptz not null,
  recorded_at timestamptz not null,
  continuity_policy text not null,
  successor_starts_at timestamptz not null,
  successor_ends_at timestamptz not null,
  actor_id text not null,
  reason text,
  reference_source text not null,
  reference_resource_type text not null,
  reference_resource_id text not null,
  primary key (company_id, id),
  constraint claim_coverage_transfers_id_check check (btrim(id) <> ''),
  constraint claim_coverage_transfers_source_grant_check check (btrim(source_grant_id) <> ''),
  constraint claim_coverage_transfers_successor_grant_check check (btrim(successor_grant_id) <> ''),
  constraint claim_coverage_transfers_claim_check check (btrim(claim_id) <> ''),
  constraint claim_coverage_transfers_line_id_check check (btrim(line_id) <> ''),
  constraint claim_coverage_transfers_execution_id_check check (btrim(execution_id) <> ''),
  constraint claim_coverage_transfers_quantity_check check (
    quantity ~ '^[0-9]+(\.[0-9]{1,12})?$'
    and quantity !~ '^0+(\.0+)?$'
  ),
  constraint claim_coverage_transfers_continuity_policy_check check (
    continuity_policy in ('remaining', 'restart', 'manual')
  ),
  constraint claim_coverage_transfers_period_check check (
    (continuity_policy = 'remaining'
      and successor_starts_at = greatest(occurred_at, recorded_at))
    or (
      continuity_policy = 'restart'
      and successor_starts_at = greatest(occurred_at, recorded_at)
      and successor_ends_at > successor_starts_at
    )
    or (
      continuity_policy = 'manual'
      and successor_starts_at >= greatest(occurred_at, recorded_at)
      and successor_ends_at > successor_starts_at
      and reason is not null
      and btrim(reason) <> ''
    )
  ),
  constraint claim_coverage_transfers_actor_check check (btrim(actor_id) <> ''),
  constraint claim_coverage_transfers_reason_check check (
    reason is null or btrim(reason) <> ''
  ),
  constraint claim_coverage_transfers_reference_contract_check check (
    reference_source = 'host' and reference_resource_type = 'replacement-delivery'
  ),
  constraint claim_coverage_transfers_reference_text_check check (
    btrim(reference_resource_id) <> ''
  ),
  constraint claim_coverage_transfers_successor_key unique (company_id, successor_grant_id),
  constraint claim_coverage_transfers_execution_key unique (company_id, execution_id),
  constraint claim_coverage_transfers_reference_key unique (
    company_id,
    reference_source,
    reference_resource_type,
    reference_resource_id
  ),
  constraint claim_coverage_transfers_grant_fk foreign key (company_id, source_grant_id)
    references warranty.grants (company_id, id),
  constraint claim_coverage_transfers_successor_grant_fk
    foreign key (company_id, successor_grant_id)
    references warranty.grants (company_id, id),
  constraint claim_coverage_transfers_claim_fk
    foreign key (company_id, claim_id, source_grant_id)
    references warranty.claims (company_id, id, grant_id),
  constraint claim_coverage_transfers_execution_fk
    foreign key (company_id, execution_id)
    references warranty.claim_executions (company_id, id),
  constraint claim_coverage_transfers_line_fk
    foreign key (company_id, claim_id, revision, line_id)
    references warranty.claim_resolution_lines (company_id, claim_id, revision, line_id)
);

create index claim_coverage_transfers_source_idx
  on warranty.claim_coverage_transfers (company_id, source_grant_id, occurred_at, id);
create index claim_coverage_transfers_claim_idx
  on warranty.claim_coverage_transfers (company_id, claim_id, revision, line_id);

create function warranty.reject_claim_coverage_transfer_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'coverage transfers are immutable' using errcode = '55000';
end;
$$;

create trigger claim_coverage_transfers_immutable
  before update or delete on warranty.claim_coverage_transfers
  for each row execute function warranty.reject_claim_coverage_transfer_mutation();

create function warranty.enforce_claim_coverage_transfer_consistency() returns trigger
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

create trigger claim_coverage_transfers_consistency
  before insert on warranty.claim_coverage_transfers
  for each row execute function warranty.enforce_claim_coverage_transfer_consistency();

alter table warranty.claim_coverage_transfers enable row level security;
alter table warranty.claim_coverage_transfers force row level security;

create policy tenant_isolation on warranty.claim_coverage_transfers
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
