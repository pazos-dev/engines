-- 0009 · Outbox durable de Warranty y entregas por consumidor, con RLS forzada por empresa.
--
-- Reproduce el contrato transversal de docs/outbox-inbox.md en el schema warranty. El rol del
-- coordinador se crea sin privilegios ni BYPASSRLS si no existe, porque la politica permisiva
-- `TO erp_outbox_coordinator` exige el rol al aplicar la migracion. Los grants del rol de
-- aplicacion los administra el host (docs/multiempresa.md).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'erp_outbox_coordinator') then
    create role erp_outbox_coordinator nologin nosuperuser nocreatedb nocreaterole nobypassrls;
  end if;
end
$$;

create table warranty.outbox_message (
  producer text not null,
  id text not null,
  company_id text not null,
  topic text not null,
  aggregate_id text not null,
  payload jsonb not null,
  idempotency_key text not null,
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, producer, id),
  unique (company_id, topic, idempotency_key),
  constraint outbox_message_status_check check (status in ('pending', 'processing', 'done', 'failed')),
  constraint outbox_message_payload_version_check check (
    jsonb_typeof(payload) = 'object'
    and payload ? 'payloadVersion'
    and jsonb_typeof(payload -> 'payloadVersion') = 'number'
    and (payload ->> 'payloadVersion') ~ '^[1-9][0-9]*$'
  )
);

create table warranty.outbox_delivery (
  company_id text not null,
  producer text not null,
  message_id text not null,
  consumer text not null,
  status text not null default 'pending',
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  locked_by text,
  locked_until timestamptz,
  claim_id uuid,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, producer, message_id, consumer),
  constraint outbox_delivery_message_fk foreign key (company_id, producer, message_id)
    references warranty.outbox_message (company_id, producer, id),
  constraint outbox_delivery_status_check check (status in ('pending', 'processing', 'done', 'failed')),
  constraint outbox_delivery_attempts_non_negative check (attempts >= 0)
);

create index outbox_delivery_claim_idx
  on warranty.outbox_delivery (company_id, consumer, status, available_at);

alter table warranty.outbox_message enable row level security;
alter table warranty.outbox_message force row level security;

create policy tenant_isolation on warranty.outbox_message
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

create policy outbox_coordinator on warranty.outbox_message
  for all to erp_outbox_coordinator
  using (true) with check (true);

alter table warranty.outbox_delivery enable row level security;
alter table warranty.outbox_delivery force row level security;

create policy tenant_isolation on warranty.outbox_delivery
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

create policy outbox_coordinator on warranty.outbox_delivery
  for all to erp_outbox_coordinator
  using (true) with check (true);

grant usage on schema warranty to erp_outbox_coordinator;
grant select, insert, update on table warranty.outbox_message, warranty.outbox_delivery
  to erp_outbox_coordinator;
