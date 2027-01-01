-- 0002 · Autorizaciones, ejecuciones, hechos materiales y outbox (docs/outbox-inbox.md). Los tres
-- hechos solo agregan; el outbox lo escribe la aplicacion con el hecho y lo reparte y reclama el
-- coordinador del host. El rol del coordinador se crea sin privilegios ni BYPASSRLS si no existe,
-- porque su politica exige el rol al aplicar la migracion. Los grants del rol de aplicacion los
-- administra el host (docs/multiempresa.md).
--
-- Recuperacion: si la migracion falla, el runner revierte la transaccion completa y no registra la
-- version; volver a correrla reintenta desde cero.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'erp_outbox_coordinator') then
    -- El rol es del cluster: otro motor puede crearlo entre la consulta y el create.
    begin
      create role erp_outbox_coordinator nologin nosuperuser nocreatedb nocreaterole nobypassrls;
    exception when duplicate_object or unique_violation then
      null;
    end;
  end if;
end
$$;

create table workorder.authorizations (
  company_id text not null,
  id text not null,
  order_id text not null,
  source text not null check (source in ('customer', 'internal')),
  decision text not null check (decision in ('approved', 'rejected')),
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and lines <> '[]'),
  actor_id text not null,
  decided_by text,
  channel text,
  quote_ref text,
  reason text,
  at timestamptz not null,
  seq bigint generated always as identity,
  primary key (company_id, id),
  foreign key (company_id, order_id) references workorder.orders (company_id, id),
  check ((source = 'customer') = (decided_by is not null)),
  check ((source = 'customer') = (channel is not null)),
  check (source = 'customer' or (decision = 'approved' and quote_ref is null and reason is null)),
  check (decision = 'approved' or reason is not null)
);

create index authorizations_order_idx on workorder.authorizations (company_id, order_id, seq);

create table workorder.executions (
  company_id text not null,
  id text not null,
  order_id text not null,
  line_id text not null,
  quantity numeric not null check (quantity > 0),
  effective_at timestamptz not null,
  actor_id text not null,
  recorded_at timestamptz not null,
  seq bigint generated always as identity,
  primary key (company_id, id),
  foreign key (company_id, order_id, line_id)
    references workorder.order_lines (company_id, order_id, id)
);

create index executions_order_idx on workorder.executions (company_id, order_id, seq);

create table workorder.material_facts (
  company_id text not null,
  id text not null,
  order_id text not null,
  line_id text not null,
  kind text not null check (kind in ('used', 'discarded', 'returned')),
  material_ref text not null,
  quantity numeric not null check (quantity > 0),
  unit text not null,
  actor_id text not null,
  origin_order_id text,
  origin_output_id text,
  recorded_at timestamptz not null,
  seq bigint generated always as identity,
  primary key (company_id, id),
  foreign key (company_id, order_id, line_id)
    references workorder.order_lines (company_id, order_id, id),
  foreign key (company_id, origin_order_id, origin_output_id)
    references workorder.order_outputs (company_id, order_id, id),
  check ((origin_order_id is null) = (origin_output_id is null))
);

create index material_facts_order_idx on workorder.material_facts (company_id, order_id, seq);

create table workorder.outbox_message (
  producer text not null,
  id text not null,
  company_id text not null,
  topic text not null,
  aggregate_id text not null,
  payload jsonb not null,
  idempotency_key text not null,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'done', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  seq bigint generated always as identity,
  primary key (company_id, producer, id),
  unique (company_id, topic, idempotency_key),
  constraint outbox_message_payload_version_check check (
    jsonb_typeof(payload) = 'object'
    and payload ? 'payloadVersion'
    and jsonb_typeof(payload -> 'payloadVersion') = 'number'
    and (payload ->> 'payloadVersion') ~ '^[1-9][0-9]*$'
  )
);

create index outbox_message_pending_idx on workorder.outbox_message (company_id, seq)
  where status = 'pending';

create table workorder.outbox_delivery (
  company_id text not null,
  producer text not null,
  message_id text not null,
  consumer text not null,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'done', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  locked_by text,
  locked_until timestamptz,
  claim_id uuid,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, producer, message_id, consumer),
  foreign key (company_id, producer, message_id)
    references workorder.outbox_message (company_id, producer, id)
);

create index outbox_delivery_claim_idx
  on workorder.outbox_delivery (company_id, consumer, status, available_at);

create trigger authorizations_append_only before update or delete on workorder.authorizations
  for each row execute function workorder.reject_row_mutation();
create trigger executions_append_only before update or delete on workorder.executions
  for each row execute function workorder.reject_row_mutation();
create trigger material_facts_append_only before update or delete on workorder.material_facts
  for each row execute function workorder.reject_row_mutation();

do $$
declare
  business_table text;
begin
  foreach business_table in array array[
    'authorizations', 'executions', 'material_facts', 'outbox_message', 'outbox_delivery'
  ] loop
    execute format('alter table workorder.%I enable row level security', business_table);
    execute format('alter table workorder.%I force row level security', business_table);
    execute format(
      'create policy tenant_isolation on workorder.%I for all
         using (company_id = current_setting(''app.company_id'', true))
         with check (company_id = current_setting(''app.company_id'', true))',
      business_table);
  end loop;
end
$$;

create policy outbox_coordinator on workorder.outbox_message
  for all to erp_outbox_coordinator
  using (true) with check (true);

create policy outbox_coordinator on workorder.outbox_delivery
  for all to erp_outbox_coordinator
  using (true) with check (true);

grant usage on schema workorder to erp_outbox_coordinator;
grant select, insert, update on table workorder.outbox_message, workorder.outbox_delivery
  to erp_outbox_coordinator;
