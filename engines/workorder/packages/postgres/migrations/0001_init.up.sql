-- 0001 · Base de WorkOrder: ingresos, agregado de la orden, notas, historial, claves idempotentes y
-- contador de numeracion. Todas las tablas llevan company_id, claves compuestas y RLS
-- ENABLE + FORCE. Notas, versiones e historial solo agregan; numero y tipo de orden son inmutables.
--
-- Recuperacion: si la migracion falla, el runner revierte la transaccion completa y no registra la
-- version; volver a correrla reintenta desde cero.

create table workorder.order_counters (
  company_id text not null primary key,
  last_number bigint not null check (last_number >= 1000)
);

create table workorder.intakes (
  company_id text not null,
  id text not null,
  customer jsonb not null,
  received_at timestamptz not null,
  received_by text not null,
  primary key (company_id, id)
);

create table workorder.orders (
  company_id text not null,
  id text not null,
  number bigint not null check (number >= 1000),
  type text not null check (type in ('customer', 'internal')),
  customer jsonb,
  party_id text generated always as (customer ->> 'partyId') stored,
  intake_id text,
  original_order_id text,
  description text,
  place text,
  opened_at timestamptz not null,
  opened_by text not null,
  promised_at timestamptz not null,
  revision integer not null check (revision >= 1),
  primary key (company_id, id),
  constraint orders_number_unique unique (company_id, number),
  foreign key (company_id, intake_id) references workorder.intakes (company_id, id),
  foreign key (company_id, original_order_id) references workorder.orders (company_id, id),
  check ((type = 'customer') = (customer is not null)),
  check (original_order_id <> id),
  check (promised_at >= opened_at)
);

create index orders_party_idx on workorder.orders (company_id, party_id, number);
create index orders_intake_idx on workorder.orders (company_id, intake_id, number);
create index orders_original_idx on workorder.orders (company_id, original_order_id, number);

create table workorder.order_outputs (
  company_id text not null,
  order_id text not null,
  id text not null,
  position integer not null check (position >= 1),
  kind text not null,
  label text not null,
  description text not null,
  identifiers jsonb not null,
  attributes jsonb not null,
  item_ids jsonb not null,
  planned_destination text not null check (planned_destination in (
    'returned_repaired', 'returned_unrepaired', 'to_stock', 'turned_into_parts', 'scrap',
    'retained_sale', 'retained_abandonment')),
  destination jsonb,
  stocked boolean not null,
  primary key (company_id, order_id, id),
  foreign key (company_id, order_id) references workorder.orders (company_id, id)
);

create table workorder.order_items (
  company_id text not null,
  order_id text not null,
  id text not null,
  position integer not null check (position >= 1),
  kind text not null,
  label text not null,
  identifiers jsonb not null,
  attributes jsonb not null,
  origin_order_id text,
  origin_output_id text,
  planned_destination text not null check (planned_destination in (
    'returned_repaired', 'returned_unrepaired', 'to_stock', 'turned_into_parts', 'scrap',
    'retained_sale', 'retained_abandonment')),
  destination jsonb,
  primary key (company_id, order_id, id),
  foreign key (company_id, order_id) references workorder.orders (company_id, id),
  foreign key (company_id, origin_order_id, origin_output_id)
    references workorder.order_outputs (company_id, order_id, id),
  check ((origin_order_id is null) = (origin_output_id is null)),
  check (origin_order_id <> order_id)
);

create table workorder.order_lines (
  company_id text not null,
  order_id text not null,
  id text not null,
  position integer not null check (position >= 1),
  description text not null,
  quantity numeric not null check (quantity > 0),
  service jsonb,
  item_ids jsonb not null,
  steps jsonb not null,
  assignees jsonb not null,
  materials jsonb not null,
  status text not null check (status in (
    'pending', 'authorized', 'in_progress', 'done', 'on_hold', 'cancelled')),
  revision integer not null check (revision >= 1),
  reason text,
  held_from text check (held_from in ('authorized', 'in_progress')),
  holds jsonb not null,
  executed_quantity numeric not null check (executed_quantity >= 0),
  consumption jsonb not null,
  unpublished_facts jsonb not null,
  primary key (company_id, order_id, id),
  foreign key (company_id, order_id) references workorder.orders (company_id, id),
  check ((status in ('on_hold', 'cancelled')) = (reason is not null)),
  check ((status = 'on_hold') = (held_from is not null)),
  check (executed_quantity <= quantity)
);

create table workorder.order_closures (
  company_id text not null,
  order_id text not null,
  position integer not null check (position >= 1),
  at timestamptz not null,
  actor_id text not null,
  reason text,
  reopened_at timestamptz,
  reopened_by text,
  reopened_reason text,
  primary key (company_id, order_id, position),
  foreign key (company_id, order_id) references workorder.orders (company_id, id),
  check ((reopened_at is null) = (reopened_by is null)),
  check ((reopened_at is null) = (reopened_reason is null))
);

-- Una orden esta cerrada mientras tenga un cierre sin reapertura, y solo puede tener uno.
create unique index order_closures_open_idx on workorder.order_closures (company_id, order_id)
  where reopened_at is null;

create table workorder.order_handovers (
  company_id text not null,
  order_id text not null,
  position integer not null check (position >= 1),
  id text not null,
  things jsonb not null,
  received_by text not null,
  handed_over_by text not null,
  at timestamptz not null,
  closure integer not null,
  primary key (company_id, order_id, position),
  foreign key (company_id, order_id) references workorder.orders (company_id, id),
  foreign key (company_id, order_id, closure)
    references workorder.order_closures (company_id, order_id, position)
);

create table workorder.order_deadline_changes (
  company_id text not null,
  order_id text not null,
  position integer not null check (position >= 1),
  previous_promised_at timestamptz not null,
  promised_at timestamptz not null,
  at timestamptz not null,
  reason text not null,
  actor_id text not null,
  waited_ms bigint not null check (waited_ms >= 0),
  primary key (company_id, order_id, position),
  foreign key (company_id, order_id) references workorder.orders (company_id, id)
);

create table workorder.notes (
  company_id text not null,
  id text not null,
  order_id text not null,
  kind text not null check (kind in ('note', 'diagnosis')),
  line_id text,
  item_id text,
  seq bigint generated always as identity,
  primary key (company_id, id),
  foreign key (company_id, order_id) references workorder.orders (company_id, id),
  check (line_id is null or item_id is null)
);

create index notes_order_idx on workorder.notes (company_id, order_id, seq);

create table workorder.note_versions (
  company_id text not null,
  note_id text not null,
  version integer not null check (version >= 1),
  text text not null,
  attachment_ids jsonb not null,
  actor_id text not null,
  at timestamptz not null,
  primary key (company_id, note_id, version),
  foreign key (company_id, note_id) references workorder.notes (company_id, id)
);

create table workorder.history (
  company_id text not null,
  seq bigint generated always as identity,
  subject_kind text not null check (subject_kind in ('order', 'intake')),
  subject_id text not null,
  operation text not null,
  revision integer not null check (revision >= 1),
  actor_id text not null,
  at timestamptz not null,
  details jsonb not null,
  primary key (company_id, seq)
);

create index history_subject_idx on workorder.history (company_id, subject_kind, subject_id, seq);

create table workorder.idempotency_keys (
  company_id text not null,
  scope text not null,
  operation text not null,
  key text not null,
  request_fingerprint text not null,
  status text not null check (status in ('in_progress', 'completed')),
  operation_id uuid not null,
  claim_id uuid,
  claimed_at timestamptz,
  result_ref text,
  result jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  expires_at timestamptz not null default (now() + interval '30 days'),
  primary key (company_id, scope, operation, key)
);

create function workorder.reject_row_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'workorder.% is append-only', tg_table_name using errcode = '23514';
end;
$$;

create trigger notes_append_only before update or delete on workorder.notes
  for each row execute function workorder.reject_row_mutation();
create trigger note_versions_append_only before update or delete on workorder.note_versions
  for each row execute function workorder.reject_row_mutation();
create trigger history_append_only before update or delete on workorder.history
  for each row execute function workorder.reject_row_mutation();

create function workorder.reject_order_identity_change() returns trigger
language plpgsql as $$
begin
  if new.number <> old.number or new.type <> old.type then
    raise exception 'workorder order number and type are immutable' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger orders_identity before update on workorder.orders
  for each row execute function workorder.reject_order_identity_change();

do $$
declare
  business_table text;
begin
  foreach business_table in array array[
    'order_counters', 'intakes', 'orders', 'order_items', 'order_lines', 'order_outputs',
    'order_closures', 'order_handovers', 'order_deadline_changes', 'notes', 'note_versions',
    'history', 'idempotency_keys'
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
