-- 0001 · Esquema pricing: listas, precios, ofertas e idempotencia por empresa con RLS forzada.
--
-- La vigencia semiabierta [valid_from, valid_to) se guarda en instantes UTC y se materializa en la
-- columna generada `validity`; las exclusiones con `btree_gist` impiden solapes concurrentes por
-- empresa aunque el dominio haya leido antes de escribir. Las claves foraneas compuestas mantienen
-- la integridad referencial dentro de una misma empresa (docs/multiempresa.md).
create extension if not exists btree_gist;

create table pricing.price_lists (
  company_id text not null,
  id text not null,
  name text not null,
  active boolean not null default true,
  primary key (company_id, id)
);

create table pricing.price_entries (
  company_id text not null,
  id text not null,
  list_id text not null,
  sellable_id text not null,
  amount_minor_units bigint not null,
  currency_code text not null,
  currency_scale smallint not null,
  valid_from timestamptz not null,
  valid_to timestamptz,
  validity tstzrange generated always as (tstzrange(valid_from, valid_to, '[)')) stored,
  origin text not null check (origin in ('list', 'manual')),
  supersedes_id text,
  primary key (company_id, id),
  constraint price_entries_amount_non_negative check (amount_minor_units >= 0),
  constraint price_entries_currency_scale check (currency_scale between 0 and 6),
  constraint price_entries_validity_window check (valid_to is null or valid_to > valid_from),
  constraint price_entries_list_fk foreign key (company_id, list_id)
    references pricing.price_lists (company_id, id),
  constraint price_entries_supersedes_fk foreign key (company_id, supersedes_id)
    references pricing.price_entries (company_id, id),
  constraint price_entries_validity_exclusion exclude using gist (
    company_id with =,
    list_id with =,
    sellable_id with =,
    currency_code with =,
    currency_scale with =,
    validity with &&
  )
);

create index price_entries_resolution_idx
  on pricing.price_entries (
    company_id, list_id, sellable_id, currency_code, currency_scale, valid_from, valid_to
  );
create index price_entries_list_history_idx
  on pricing.price_entries (company_id, list_id, valid_from, id);

create table pricing.offers (
  company_id text not null,
  id text not null,
  sellable_id text not null,
  amount_minor_units bigint not null,
  currency_code text not null,
  currency_scale smallint not null,
  valid_from timestamptz not null,
  valid_to timestamptz,
  validity tstzrange generated always as (tstzrange(valid_from, valid_to, '[)')) stored,
  supersedes_id text,
  primary key (company_id, id),
  constraint offers_amount_non_negative check (amount_minor_units >= 0),
  constraint offers_currency_scale check (currency_scale between 0 and 6),
  constraint offers_validity_window check (valid_to is null or valid_to > valid_from),
  constraint offers_supersedes_fk foreign key (company_id, supersedes_id)
    references pricing.offers (company_id, id),
  constraint offers_validity_exclusion exclude using gist (
    company_id with =,
    sellable_id with =,
    currency_code with =,
    currency_scale with =,
    validity with &&
  )
);

create index offers_resolution_idx
  on pricing.offers (
    company_id, sellable_id, currency_code, currency_scale, valid_from, valid_to
  );
create index offers_history_idx
  on pricing.offers (company_id, sellable_id, valid_from, id);

create table pricing.idempotency_keys (
  company_id text not null,
  scope text not null,
  operation text not null,
  key text not null,
  request_fingerprint text not null,
  status text not null check (status in ('in_progress', 'completed')),
  operation_id uuid not null default gen_random_uuid(),
  claim_id uuid,
  claimed_at timestamptz,
  result_ref text,
  result jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  expires_at timestamptz not null default (now() + interval '30 days'),
  primary key (company_id, scope, operation, key)
);

alter table pricing.price_lists enable row level security;
alter table pricing.price_lists force row level security;

create policy tenant_isolation on pricing.price_lists
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table pricing.price_entries enable row level security;
alter table pricing.price_entries force row level security;

create policy tenant_isolation on pricing.price_entries
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table pricing.offers enable row level security;
alter table pricing.offers force row level security;

create policy tenant_isolation on pricing.offers
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table pricing.idempotency_keys enable row level security;
alter table pricing.idempotency_keys force row level security;

create policy tenant_isolation on pricing.idempotency_keys
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
