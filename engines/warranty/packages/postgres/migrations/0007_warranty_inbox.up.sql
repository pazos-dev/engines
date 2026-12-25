-- 0007 · Inbox durable de Warranty para hechos externos ya procesados.
--
-- Registra por empresa, productor, consumidor y message_id el fingerprint canonico del payload,
-- el estado del resultado (processed/ignored), el resultado JSONB y los instantes explicitos de
-- recepcion/procesamiento. La PK y las politicas RLS siguen docs/outbox-inbox.md y multiempresa.md;
-- las filas son inmutables para garantizar que el replay devuelva siempre el resultado guardado.
create table warranty.inbox_message (
  company_id text not null,
  producer text not null,
  consumer text not null,
  message_id text not null,
  topic text not null,
  payload_version integer not null,
  payload_fingerprint text not null,
  status text not null,
  result jsonb not null,
  received_at timestamptz not null,
  processed_at timestamptz not null,
  primary key (company_id, producer, consumer, message_id),
  constraint inbox_message_text_check check (
    btrim(producer) <> '' and btrim(consumer) <> ''
    and btrim(message_id) <> '' and btrim(topic) <> ''
  ),
  constraint inbox_message_payload_version_check check (payload_version >= 1),
  constraint inbox_message_fingerprint_check check (payload_fingerprint ~ '^[0-9a-f]{64}$'),
  constraint inbox_message_status_check check (status in ('processed', 'ignored')),
  constraint inbox_message_result_check check (jsonb_typeof(result) = 'object')
);

create index inbox_message_topic_idx
  on warranty.inbox_message (company_id, topic, processed_at);
create index inbox_message_received_idx
  on warranty.inbox_message (company_id, received_at);

create function warranty.reject_inbox_message_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'inbox messages are immutable' using errcode = '55000';
end;
$$;

create trigger inbox_message_immutable
  before update or delete on warranty.inbox_message
  for each row execute function warranty.reject_inbox_message_mutation();

alter table warranty.inbox_message enable row level security;
alter table warranty.inbox_message force row level security;

create policy tenant_isolation on warranty.inbox_message
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
