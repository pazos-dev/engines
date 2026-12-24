-- 0001 · Esquema warranty: politicas versionadas, asignaciones y snapshots con RLS forzada.
--
-- Cada politica conserva version monotona (trigger) y sus snapshots congelados viven por version
-- con FK compuesta por empresa; las asignaciones tienen unicidad logica general o por tercero
-- (`NULLS NOT DISTINCT`). Las FK y claves empiezan por company_id (docs/multiempresa.md) y la
-- politica tenant_isolation acota lectura/escritura a `app.company_id`, fijado por transaccion.
create table warranty.policies (
  company_id text not null,
  id text not null,
  name text not null,
  description text,
  direction text not null check (direction in ('issued', 'received')),
  starts_on text not null check (starts_on in ('invoice', 'delivery', 'activation', 'manual')),
  term_length bigint not null check (term_length >= 1),
  term_unit text not null check (term_unit in ('day', 'month', 'year')),
  coverage jsonb not null check (jsonb_typeof(coverage) = 'object'),
  replacement_policy text not null check (replacement_policy in ('remaining', 'restart', 'manual')),
  active boolean not null default true,
  version integer not null check (version >= 1),
  primary key (company_id, id)
);

create index policies_list_idx
  on warranty.policies (company_id, direction, active, id);

create table warranty.policy_assignments (
  company_id text not null,
  id text not null,
  policy_id text not null,
  sellable_id text not null,
  counterparty_id text,
  active boolean not null default true,
  primary key (company_id, id),
  constraint policy_assignments_logical_key unique nulls not distinct
    (company_id, policy_id, sellable_id, counterparty_id),
  constraint policy_assignments_policy_fk foreign key (company_id, policy_id)
    references warranty.policies (company_id, id)
);

create index policy_assignments_sellable_idx
  on warranty.policy_assignments (company_id, sellable_id, id);
create index policy_assignments_policy_idx
  on warranty.policy_assignments (company_id, policy_id, id);
create index policy_assignments_counterparty_idx
  on warranty.policy_assignments (company_id, counterparty_id)
  where counterparty_id is not null;

create table warranty.policy_snapshots (
  company_id text not null,
  policy_id text not null,
  policy_version integer not null check (policy_version >= 1),
  schema_version integer not null check (schema_version >= 1),
  name text not null,
  description text,
  direction text not null check (direction in ('issued', 'received')),
  starts_on text not null check (starts_on in ('invoice', 'delivery', 'activation', 'manual')),
  term_length bigint not null check (term_length >= 1),
  term_unit text not null check (term_unit in ('day', 'month', 'year')),
  coverage jsonb not null check (jsonb_typeof(coverage) = 'object'),
  replacement_policy text not null check (replacement_policy in ('remaining', 'restart', 'manual')),
  tracking text not null check (tracking in ('quantity', 'unit')),
  primary key (company_id, policy_id, policy_version, tracking),
  constraint policy_snapshots_policy_fk foreign key (company_id, policy_id)
    references warranty.policies (company_id, id)
);

create function warranty.enforce_policy_version() returns trigger
language plpgsql as $$
begin
  if new.company_id <> old.company_id or new.id <> old.id then
    raise exception 'policy identity is immutable' using errcode = '23514';
  end if;
  if new.version < old.version or new.version > old.version + 1 then
    raise exception 'policy version must stay monotonic and increase by at most one'
      using errcode = '23514';
  end if;
  if new.active <> old.active and new.version <= old.version then
    raise exception 'policy active change requires a version increment' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger policies_version_monotonic
  before update on warranty.policies
  for each row execute function warranty.enforce_policy_version();

create function warranty.reject_policy_snapshot_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'policy snapshots are immutable' using errcode = '55000';
end;
$$;

create trigger policy_snapshots_immutable
  before update or delete on warranty.policy_snapshots
  for each row execute function warranty.reject_policy_snapshot_mutation();

alter table warranty.policies enable row level security;
alter table warranty.policies force row level security;

create policy tenant_isolation on warranty.policies
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table warranty.policy_assignments enable row level security;
alter table warranty.policy_assignments force row level security;

create policy tenant_isolation on warranty.policy_assignments
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table warranty.policy_snapshots enable row level security;
alter table warranty.policy_snapshots force row level security;

create policy tenant_isolation on warranty.policy_snapshots
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
