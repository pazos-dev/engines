-- 0001 · Baseline de Billing: idempotencia, outbox, entregas, inbox y RLS forzada por empresa.
--
-- El rol del coordinador de outbox se crea sin privilegios ni BYPASSRLS si no existe, porque la
-- politica permisiva `TO erp_outbox_coordinator` exige el rol al aplicar la migracion. Los grants
-- del rol de aplicacion los administra el host (docs/multiempresa.md).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'erp_outbox_coordinator') then
    create role erp_outbox_coordinator nologin nosuperuser nocreatedb nocreaterole nobypassrls;
  end if;
end
$$;

create table billing.idempotency_keys (
  company_id text not null,
  scope text not null,
  operation text not null,
  key text not null,
  request_fingerprint text not null,
  status text not null,
  operation_id uuid not null default gen_random_uuid(),
  claim_id uuid,
  claimed_at timestamptz,
  result_ref text,
  result jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  expires_at timestamptz not null default (now() + interval '30 days'),
  primary key (company_id, scope, operation, key),
  constraint idempotency_keys_status_check check (status in ('in_progress', 'completed'))
);

create table billing.outbox_message (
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

create table billing.outbox_delivery (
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
    references billing.outbox_message (company_id, producer, id),
  constraint outbox_delivery_status_check check (status in ('pending', 'processing', 'done', 'failed')),
  constraint outbox_delivery_attempts_non_negative check (attempts >= 0)
);

create index outbox_delivery_claim_idx
  on billing.outbox_delivery (company_id, consumer, status, available_at);

create table billing.inbox_message (
  company_id text not null,
  producer text not null,
  consumer text not null,
  message_id text not null,
  received_at timestamptz not null default now(),
  primary key (company_id, producer, consumer, message_id)
);

alter table billing.idempotency_keys enable row level security;
alter table billing.idempotency_keys force row level security;

create policy tenant_isolation on billing.idempotency_keys
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.outbox_message enable row level security;
alter table billing.outbox_message force row level security;

create policy tenant_isolation on billing.outbox_message
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

create policy outbox_coordinator on billing.outbox_message
  for all to erp_outbox_coordinator
  using (true) with check (true);

alter table billing.outbox_delivery enable row level security;
alter table billing.outbox_delivery force row level security;

create policy tenant_isolation on billing.outbox_delivery
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

create policy outbox_coordinator on billing.outbox_delivery
  for all to erp_outbox_coordinator
  using (true) with check (true);

alter table billing.inbox_message enable row level security;
alter table billing.inbox_message force row level security;

create policy tenant_isolation on billing.inbox_message
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

grant usage on schema billing to erp_outbox_coordinator;
grant select, insert, update on table billing.outbox_message, billing.outbox_delivery
  to erp_outbox_coordinator;
