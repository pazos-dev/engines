-- 0005 · Ciclo de vida de garantias: activacion, correcciones de fechas y anulacion.
--
-- Hechos append-only por empresa que derivan vigencia y estado sin columna status mutable ni cron;
-- cada tabla lleva company_id, claves/unicos/FK compuestas por empresa, inmutabilidad por trigger
-- e indices para busquedas por vigencia, unidad y referencias fisicas. RLS forzada por app.company_id.
create table warranty.grant_activations (
  company_id text not null,
  id text not null,
  grant_id text not null,
  trigger_kind text not null check (
    trigger_kind in ('invoice', 'delivery', 'activation', 'manual')
  ),
  starts_at timestamptz,
  pending_reason text,
  fact_key text not null check (btrim(fact_key) <> ''),
  actor_id text check (actor_id is null or btrim(actor_id) <> ''),
  reason text check (reason is null or btrim(reason) <> ''),
  recorded_at timestamptz not null,
  primary key (company_id, id),
  constraint grant_activations_grant_key unique (company_id, grant_id),
  constraint grant_activations_fact_key unique (company_id, grant_id, fact_key),
  constraint grant_activations_date_check check (
    (starts_at is not null and pending_reason is null)
    or (starts_at is null and pending_reason is not null and btrim(pending_reason) <> '')
  ),
  constraint grant_activations_grant_fk foreign key (company_id, grant_id)
    references warranty.grants (company_id, id)
);

create index grant_activations_recorded_idx
  on warranty.grant_activations (company_id, grant_id, recorded_at, id);
create index grant_activations_starts_at_idx
  on warranty.grant_activations (company_id, starts_at, grant_id)
  where starts_at is not null;

create table warranty.grant_date_corrections (
  company_id text not null,
  id text not null,
  grant_id text not null,
  previous_starts_at timestamptz,
  previous_ends_at timestamptz,
  new_starts_at timestamptz not null,
  new_ends_at timestamptz not null,
  actor_id text not null check (btrim(actor_id) <> ''),
  reason text not null check (btrim(reason) <> ''),
  fact_key text not null check (btrim(fact_key) <> ''),
  recorded_at timestamptz not null,
  primary key (company_id, id),
  constraint grant_date_corrections_range_check check (new_ends_at > new_starts_at),
  constraint grant_date_corrections_previous_check check (
    (previous_starts_at is null and previous_ends_at is null)
    or (
      previous_starts_at is not null
      and previous_ends_at is not null
      and previous_ends_at > previous_starts_at
    )
  ),
  constraint grant_date_corrections_fact_key unique (company_id, grant_id, fact_key),
  constraint grant_date_corrections_grant_fk foreign key (company_id, grant_id)
    references warranty.grants (company_id, id)
);

create index grant_date_corrections_recorded_idx
  on warranty.grant_date_corrections (company_id, grant_id, recorded_at, id);
create index grant_date_corrections_new_ends_idx
  on warranty.grant_date_corrections (company_id, new_ends_at, grant_id);

create table warranty.grant_cancellations (
  company_id text not null,
  id text not null,
  grant_id text not null,
  actor_id text not null check (btrim(actor_id) <> ''),
  reason text not null check (btrim(reason) <> ''),
  fact_key text not null check (btrim(fact_key) <> ''),
  recorded_at timestamptz not null,
  primary key (company_id, id),
  constraint grant_cancellations_grant_key unique (company_id, grant_id),
  constraint grant_cancellations_fact_key unique (company_id, grant_id, fact_key),
  constraint grant_cancellations_grant_fk foreign key (company_id, grant_id)
    references warranty.grants (company_id, id)
);

create index grant_cancellations_recorded_idx
  on warranty.grant_cancellations (company_id, grant_id, recorded_at, id);

create function warranty.reject_grant_lifecycle_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'grant lifecycle facts are append-only' using errcode = '55000';
end;
$$;

create trigger grant_activations_immutable
  before update or delete on warranty.grant_activations
  for each row execute function warranty.reject_grant_lifecycle_mutation();

create trigger grant_date_corrections_immutable
  before update or delete on warranty.grant_date_corrections
  for each row execute function warranty.reject_grant_lifecycle_mutation();

create trigger grant_cancellations_immutable
  before update or delete on warranty.grant_cancellations
  for each row execute function warranty.reject_grant_lifecycle_mutation();

create index grants_starts_at_idx
  on warranty.grants (company_id, starts_at, id)
  where starts_at is not null;
create index grants_ends_at_idx
  on warranty.grants (company_id, ends_at, id)
  where ends_at is not null;
create index grants_physical_references_idx
  on warranty.grants using gin (physical_references jsonb_path_ops);

alter table warranty.grant_activations enable row level security;
alter table warranty.grant_activations force row level security;

create policy tenant_isolation on warranty.grant_activations
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table warranty.grant_date_corrections enable row level security;
alter table warranty.grant_date_corrections force row level security;

create policy tenant_isolation on warranty.grant_date_corrections
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table warranty.grant_cancellations enable row level security;
alter table warranty.grant_cancellations force row level security;

create policy tenant_isolation on warranty.grant_cancellations
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
