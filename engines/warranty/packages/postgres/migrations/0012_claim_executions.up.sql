-- 0012 · Ejecuciones parciales de reclamos con referencias opacas, inmutabilidad y RLS forzada.
--
-- Cada ejecucion es un hecho inmutable hijo de un reclamo y de una linea de su revision de
-- resolucion vigente, con snapshot de kind/effect, cantidad exacta positiva, referencia opaca
-- unica por empresa y fuente/recurso, instante efectivo y de registro. No se modifica ni elimina.
-- Las reservas de cobertura guardan ademas la linea base ejecutada absoluta con la que se crearon,
-- para atribuir ejecuciones sin solaparlas entre revisiones.
alter table warranty.grant_coverage_reservations
  add column executed_baseline text not null default '0',
  add constraint grant_coverage_reservations_baseline_check check (
    executed_baseline ~ '^[0-9]+(\.[0-9]{1,12})?$'
  );

create or replace function warranty.enforce_coverage_reservation_mutation() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'coverage reservations cannot be deleted' using errcode = '55000';
  end if;
  if new.company_id <> old.company_id
     or new.grant_id <> old.grant_id
     or new.claim_id <> old.claim_id
     or new.revision <> old.revision
     or new.line_id <> old.line_id
     or new.quantity <> old.quantity
     or new.executed_baseline <> old.executed_baseline
     or new.created_at <> old.created_at
  then
    raise exception 'coverage reservation identity, baseline and quantity are immutable'
      using errcode = '55000';
  end if;
  if old.status <> 'active' then
    raise exception 'coverage reservation status is final' using errcode = '55000';
  end if;
  if new.status not in ('released', 'consumed') then
    raise exception 'coverage reservation can only transition from active to released or consumed'
      using errcode = '23514';
  end if;
  if new.released_at is null
     or new.released_actor_id is null
     or btrim(new.released_actor_id) = ''
     or new.release_reason is null
     or btrim(new.release_reason) = ''
  then
    raise exception 'coverage reservation release audit is required' using errcode = '23514';
  end if;
  if new.released_at < old.created_at then
    raise exception 'coverage reservation released_at cannot precede created_at'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
create table warranty.claim_executions (
  company_id text not null,
  id text not null,
  grant_id text not null,
  claim_id text not null,
  revision integer not null check (revision >= 1),
  line_id text not null,
  kind text not null check (
    kind in ('repair', 'refund', 'other')
  ),
  effect text not null check (effect in ('preserve', 'transfer', 'terminate')),
  quantity text not null,
  reference_source text not null,
  reference_resource_type text not null,
  reference_resource_id text not null,
  occurred_at timestamptz not null,
  recorded_at timestamptz not null,
  actor_id text,
  process text,
  primary key (company_id, id),
  constraint claim_executions_id_check check (btrim(id) <> ''),
  constraint claim_executions_grant_check check (btrim(grant_id) <> ''),
  constraint claim_executions_claim_check check (btrim(claim_id) <> ''),
  constraint claim_executions_line_id_check check (btrim(line_id) <> ''),
  constraint claim_executions_quantity_check check (
    quantity ~ '^[0-9]+(\.[0-9]{1,12})?$'
    and quantity !~ '^0+(\.0+)?$'
  ),
  constraint claim_executions_effect_kind_check check (
    (kind = 'repair' and effect = 'preserve')
    or (kind in ('refund', 'other') and effect in ('preserve', 'terminate'))
  ),
  constraint claim_executions_reference_contract_check check (
    (kind = 'repair' and reference_source = 'workorder' and reference_resource_type = 'work-order')
    or (kind = 'refund' and reference_source = 'billing'
        and reference_resource_type = 'refund-confirmation')
    or (kind = 'other' and reference_source = 'host'
        and reference_resource_type = 'evidence')
  ),
  constraint claim_executions_reference_source_check check (btrim(reference_source) <> ''),
  constraint claim_executions_reference_type_check check (btrim(reference_resource_type) <> ''),
  constraint claim_executions_reference_id_check check (btrim(reference_resource_id) <> ''),
  constraint claim_executions_actor_check check (actor_id is null or btrim(actor_id) <> ''),
  constraint claim_executions_process_check check (process is null or btrim(process) <> ''),
  constraint claim_executions_reference_key unique (
    company_id,
    reference_source,
    reference_resource_type,
    reference_resource_id
  ),
  constraint claim_executions_grant_fk foreign key (company_id, grant_id)
    references warranty.grants (company_id, id),
  constraint claim_executions_claim_fk foreign key (company_id, claim_id, grant_id)
    references warranty.claims (company_id, id, grant_id),
  constraint claim_executions_line_fk foreign key (company_id, claim_id, revision, line_id)
    references warranty.claim_resolution_lines (company_id, claim_id, revision, line_id)
);

create index claim_executions_claim_recorded_idx
  on warranty.claim_executions (company_id, claim_id, recorded_at, id);
create index claim_executions_claim_line_idx
  on warranty.claim_executions (company_id, claim_id, line_id);
create index claim_executions_grant_effect_idx
  on warranty.claim_executions (company_id, grant_id, effect, recorded_at);

create function warranty.reject_claim_execution_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'claim executions are immutable' using errcode = '55000';
end;
$$;

create function warranty.enforce_claim_execution_line_snapshot() returns trigger
language plpgsql as $$
declare
  expected_kind text;
  expected_effect text;
begin
  if new.kind not in ('repair', 'refund', 'other') then
    return new;
  end if;
  if not (
    (new.kind = 'repair' and new.effect = 'preserve')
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

create trigger claim_executions_immutable
  before update or delete on warranty.claim_executions
  for each row execute function warranty.reject_claim_execution_mutation();

create trigger claim_executions_line_contract
  before insert on warranty.claim_executions
  for each row execute function warranty.enforce_claim_execution_line_snapshot();

alter table warranty.claim_executions enable row level security;
alter table warranty.claim_executions force row level security;

create policy tenant_isolation on warranty.claim_executions
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
