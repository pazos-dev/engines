-- 0011 · Resoluciones de reclamo, revisiones inmutables y reservas de cobertura con RLS forzada.
--
-- Cada reclamo tiene un puntero unico a su revision vigente; las revisiones y sus lineas son
-- inmutables y la suma de lineas se valida en el dominio contra la cantidad reclamada. Las
-- reservas guardan historia (active -> released/consumed) con auditoria de liberacion y una
-- reserva activa unica por linea de revision. No se eliminan filas de resolucion ni reservas.
alter table warranty.claims
  add constraint claims_company_id_id_grant_id_key unique (company_id, id, grant_id);

create table warranty.claim_resolution_revisions (
  company_id text not null,
  claim_id text not null,
  revision integer not null check (revision >= 1),
  line_count integer not null check (line_count >= 1),
  actor_id text not null,
  reason text not null,
  recorded_at timestamptz not null,
  primary key (company_id, claim_id, revision),
  constraint claim_resolution_revisions_actor_check check (btrim(actor_id) <> ''),
  constraint claim_resolution_revisions_reason_check check (btrim(reason) <> ''),
  constraint claim_resolution_revisions_claim_fk foreign key (company_id, claim_id)
    references warranty.claims (company_id, id)
);

create table warranty.claim_resolution_lines (
  company_id text not null,
  claim_id text not null,
  revision integer not null check (revision >= 1),
  line_id text not null,
  kind text not null check (
    kind in ('repair', 'replacement', 'refund', 'reject', 'other')
  ),
  quantity text not null,
  effect text not null check (effect in ('preserve', 'transfer', 'terminate')),
  description text,
  notes text,
  primary key (company_id, claim_id, revision, line_id),
  constraint claim_resolution_lines_line_id_check check (btrim(line_id) <> ''),
  constraint claim_resolution_lines_quantity_check check (
    quantity ~ '^[0-9]+(\.[0-9]{1,12})?$'
    and quantity !~ '^0+(\.0+)?$'
  ),
  constraint claim_resolution_lines_effect_kind_check check (
    (kind = 'repair' and effect = 'preserve')
    or (kind = 'replacement' and effect = 'transfer')
    or (kind = 'reject' and effect = 'preserve')
    or (kind in ('refund', 'other') and effect in ('preserve', 'terminate'))
  ),
  constraint claim_resolution_lines_description_check check (
    description is null or btrim(description) <> ''
  ),
  constraint claim_resolution_lines_required_description_check check (
    kind not in ('reject', 'other')
    or (description is not null and btrim(description) <> '')
  ),
  constraint claim_resolution_lines_notes_check check (
    notes is null or btrim(notes) <> ''
  ),
  constraint claim_resolution_lines_revision_fk foreign key (company_id, claim_id, revision)
    references warranty.claim_resolution_revisions (company_id, claim_id, revision)
);

create table warranty.claim_resolutions (
  company_id text not null,
  claim_id text not null,
  current_revision integer not null check (current_revision >= 1),
  primary key (company_id, claim_id),
  constraint claim_resolutions_claim_fk foreign key (company_id, claim_id)
    references warranty.claims (company_id, id),
  constraint claim_resolutions_revision_fk foreign key (company_id, claim_id, current_revision)
    references warranty.claim_resolution_revisions (company_id, claim_id, revision)
);

create function warranty.reject_claim_resolution_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'claim resolution revisions and lines are immutable' using errcode = '55000';
end;
$$;

create trigger claim_resolution_revisions_immutable
  before update or delete on warranty.claim_resolution_revisions
  for each row execute function warranty.reject_claim_resolution_mutation();

create trigger claim_resolution_lines_immutable
  before update or delete on warranty.claim_resolution_lines
  for each row execute function warranty.reject_claim_resolution_mutation();

create function warranty.enforce_claim_resolution_line_limit() returns trigger
language plpgsql as $$
declare
  expected_count integer;
  existing_count integer;
begin
  select line_count into expected_count
    from warranty.claim_resolution_revisions
   where company_id = new.company_id
     and claim_id = new.claim_id
     and revision = new.revision
   for update;
  if not found then
    return new;
  end if;
  select count(*) into existing_count
    from warranty.claim_resolution_lines
   where company_id = new.company_id
     and claim_id = new.claim_id
     and revision = new.revision;
  if existing_count >= expected_count then
    raise exception 'claim resolution revision lines are immutable and complete'
      using errcode = '55000';
  end if;
  return new;
end;
$$;

create trigger claim_resolution_lines_limit
  before insert on warranty.claim_resolution_lines
  for each row execute function warranty.enforce_claim_resolution_line_limit();

create function warranty.enforce_claim_resolution_pointer() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'claim resolution pointer cannot be deleted' using errcode = '55000';
  end if;
  if new.company_id <> old.company_id or new.claim_id <> old.claim_id then
    raise exception 'claim resolution pointer identity is immutable' using errcode = '55000';
  end if;
  if new.current_revision <> old.current_revision + 1 then
    raise exception 'claim resolution pointer must advance by exactly one revision'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger claim_resolutions_pointer
  before update or delete on warranty.claim_resolutions
  for each row execute function warranty.enforce_claim_resolution_pointer();

create table warranty.grant_coverage_reservations (
  company_id text not null,
  grant_id text not null,
  claim_id text not null,
  revision integer not null check (revision >= 1),
  line_id text not null,
  quantity text not null,
  status text not null check (status in ('active', 'released', 'consumed')),
  created_at timestamptz not null,
  released_at timestamptz,
  released_actor_id text,
  release_reason text,
  primary key (company_id, claim_id, revision, line_id),
  constraint grant_coverage_reservations_line_id_check check (btrim(line_id) <> ''),
  constraint grant_coverage_reservations_quantity_check check (
    quantity ~ '^[0-9]+(\.[0-9]{1,12})?$'
    and quantity !~ '^0+(\.0+)?$'
  ),
  constraint grant_coverage_reservations_audit_check check (
    (
      status = 'active'
      and released_at is null
      and released_actor_id is null
      and release_reason is null
    )
    or (
      status in ('released', 'consumed')
      and released_at is not null
      and released_actor_id is not null
      and btrim(released_actor_id) <> ''
      and release_reason is not null
      and btrim(release_reason) <> ''
    )
  ),
  constraint grant_coverage_reservations_release_time_check check (
    released_at is null or released_at >= created_at
  ),
  constraint grant_coverage_reservations_grant_fk foreign key (company_id, grant_id)
    references warranty.grants (company_id, id),
  constraint grant_coverage_reservations_claim_fk
    foreign key (company_id, claim_id, grant_id)
    references warranty.claims (company_id, id, grant_id),
  constraint grant_coverage_reservations_line_fk
    foreign key (company_id, claim_id, revision, line_id)
    references warranty.claim_resolution_lines (company_id, claim_id, revision, line_id)
);

create index grant_coverage_reservations_grant_status_idx
  on warranty.grant_coverage_reservations (company_id, grant_id, status);
create index grant_coverage_reservations_claim_revision_idx
  on warranty.grant_coverage_reservations (company_id, claim_id, revision);
create unique index grant_coverage_reservations_active_line_key
  on warranty.grant_coverage_reservations (company_id, claim_id, revision, line_id)
  where status = 'active';

create function warranty.enforce_coverage_reservation_mutation() returns trigger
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
     or new.created_at <> old.created_at
  then
    raise exception 'coverage reservation identity and quantity are immutable'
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

create trigger grant_coverage_reservations_guarded
  before update or delete on warranty.grant_coverage_reservations
  for each row execute function warranty.enforce_coverage_reservation_mutation();

alter table warranty.claim_resolution_revisions enable row level security;
alter table warranty.claim_resolution_revisions force row level security;

create policy tenant_isolation on warranty.claim_resolution_revisions
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table warranty.claim_resolution_lines enable row level security;
alter table warranty.claim_resolution_lines force row level security;

create policy tenant_isolation on warranty.claim_resolution_lines
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table warranty.claim_resolutions enable row level security;
alter table warranty.claim_resolutions force row level security;

create policy tenant_isolation on warranty.claim_resolutions
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table warranty.grant_coverage_reservations enable row level security;
alter table warranty.grant_coverage_reservations force row level security;

create policy tenant_isolation on warranty.grant_coverage_reservations
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
