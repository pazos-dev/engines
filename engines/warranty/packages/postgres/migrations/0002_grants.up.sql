-- 0002 · Garantias emitidas/recibidas, evidencia auditada e idempotencia local por empresa.
--
-- Cada grant congela su snapshot de condiciones en JSONB, guarda el sujeto por cantidad o unidad,
-- el hecho de origen durable y sus fechas sin inventar; la unicidad de hecho de origen es parcial
-- (solo filas con productor) y usa coalesce para tratar linea/unidad ausentes como el mismo hueco.
-- La evidencia conserva historial de retiro con justificacion; las claves idempotentes siguen el
-- contrato transversal. Todas las tablas llevan company_id, RLS forzada y FK compuestas.
create table warranty.grants (
  company_id text not null,
  id text not null,
  direction text not null check (direction in ('issued', 'received')),
  subject_kind text not null check (subject_kind in ('quantity', 'unit')),
  sellable_id text not null,
  unit_id text,
  quantity text not null,
  physical_references jsonb not null default '[]'::jsonb,
  counterparty_id text not null,
  snapshot jsonb not null,
  origin text not null check (origin in ('billing', 'manual', 'replacement', 'import')),
  starts_on text not null check (starts_on in ('invoice', 'delivery', 'activation', 'manual')),
  recorded_at timestamptz not null,
  occurred_at timestamptz,
  starts_at timestamptz,
  ends_at timestamptz,
  producer text,
  fact_kind text,
  fact_id text,
  source_document_id text,
  source_line_id text,
  source_unit_id text,
  actor_id text,
  reason text,
  historical_state text,
  historical_fact_verified boolean not null default false,
  primary key (company_id, id),
  constraint grants_snapshot_shape_check check (jsonb_typeof(snapshot) = 'object'),
  constraint grants_physical_references_shape_check check (jsonb_typeof(physical_references) = 'array'),
  constraint grants_subject_shape_check check (
    (subject_kind = 'unit' and unit_id is not null and quantity = '1')
    or (subject_kind = 'quantity' and unit_id is null)
  ),
  constraint grants_quantity_check check (
    quantity ~ '^[0-9]+(\.[0-9]{1,12})?$'
    and quantity !~ '^0+(\.0+)?$'
  ),
  constraint grants_source_fact_shape_check check (
    (
      producer is null
      and fact_kind is null
      and fact_id is null
      and source_document_id is null
      and source_line_id is null
      and source_unit_id is null
    )
    or (producer is not null and fact_kind is not null and fact_id is not null)
  ),
  constraint grants_source_unit_check check (
    source_unit_id is null
    or (subject_kind = 'unit' and source_unit_id = unit_id)
  ),
  constraint grants_historical_state_check check (
    historical_state is null or historical_state in ('expired', 'annulled')
  ),
  constraint grants_historical_origin_check check (
    origin = 'import' or (historical_state is null and historical_fact_verified = false)
  ),
  constraint grants_historical_verified_check check (
    historical_state is null or (origin = 'import' and historical_fact_verified)
  )
);

create unique index grants_source_fact_key
  on warranty.grants (
    company_id,
    producer,
    fact_kind,
    fact_id,
    coalesce(source_line_id, ''),
    coalesce(source_unit_id, '')
  )
  where producer is not null;
create index grants_sellable_idx on warranty.grants (company_id, sellable_id, subject_kind, id);
create index grants_unit_idx
  on warranty.grants (company_id, unit_id, id) where unit_id is not null;
create index grants_counterparty_idx on warranty.grants (company_id, counterparty_id, id);
create index grants_direction_idx on warranty.grants (company_id, direction, id);
create index grants_origin_idx on warranty.grants (company_id, origin, id);
create index grants_source_document_idx
  on warranty.grants (company_id, source_document_id)
  where source_document_id is not null;

create table warranty.grant_evidence (
  company_id text not null,
  grant_id text not null,
  document_id text not null,
  kind text not null check (
    kind in (
      'purchase-proof',
      'photo',
      'video',
      'technical-report',
      'serial-proof',
      'other'
    )
  ),
  description text check (description is null or btrim(description) <> ''),
  added_at timestamptz not null,
  actor_id text not null check (btrim(actor_id) <> ''),
  removed_at timestamptz,
  removed_actor_id text,
  removal_reason text,
  primary key (company_id, grant_id, document_id),
  constraint grant_evidence_document_check check (btrim(document_id) <> ''),
  constraint grant_evidence_removal_check check (
    (
      removed_at is null
      and removed_actor_id is null
      and removal_reason is null
    )
    or (
      removed_at is not null
      and removed_actor_id is not null
      and btrim(removed_actor_id) <> ''
      and removal_reason is not null
      and btrim(removal_reason) <> ''
    )
  ),
  constraint grant_evidence_grant_fk foreign key (company_id, grant_id)
    references warranty.grants (company_id, id)
);

create index grant_evidence_document_idx on warranty.grant_evidence (company_id, document_id);

create table warranty.idempotency_keys (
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
  primary key (company_id, scope, operation, key),
  constraint idempotency_keys_identity_check check (
    btrim(scope) <> '' and btrim(operation) <> '' and btrim(key) <> ''
  )
);

create index idempotency_keys_expiry_idx
  on warranty.idempotency_keys (company_id, expires_at)
  where status = 'completed';

create function warranty.reject_grant_mutation() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'grants are immutable' using errcode = '55000';
  end if;
  if new.company_id <> old.company_id
     or new.id <> old.id
     or new.direction <> old.direction
     or new.subject_kind <> old.subject_kind
     or new.sellable_id <> old.sellable_id
     or new.unit_id is distinct from old.unit_id
     or new.quantity <> old.quantity
     or new.physical_references is distinct from old.physical_references
     or new.counterparty_id <> old.counterparty_id
     or new.snapshot is distinct from old.snapshot
     or new.origin <> old.origin
     or new.starts_on <> old.starts_on
     or new.recorded_at <> old.recorded_at
     or new.producer is distinct from old.producer
     or new.fact_kind is distinct from old.fact_kind
     or new.fact_id is distinct from old.fact_id
     or new.source_document_id is distinct from old.source_document_id
     or new.source_line_id is distinct from old.source_line_id
     or new.source_unit_id is distinct from old.source_unit_id
     or new.actor_id is distinct from old.actor_id
     or new.reason is distinct from old.reason
     or new.occurred_at is distinct from old.occurred_at
     or new.starts_at is distinct from old.starts_at
     or new.ends_at is distinct from old.ends_at
     or new.historical_state is distinct from old.historical_state
     or new.historical_fact_verified is distinct from old.historical_fact_verified
  then
    raise exception 'grant immutable fields cannot change' using errcode = '55000';
  end if;
  return new;
end;
$$;

create trigger grants_immutable
  before update or delete on warranty.grants
  for each row execute function warranty.reject_grant_mutation();

create function warranty.enforce_grant_evidence_history() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'grant evidence history cannot be deleted' using errcode = '55000';
  end if;
  if new.company_id <> old.company_id
     or new.grant_id <> old.grant_id
     or new.document_id <> old.document_id
     or new.kind <> old.kind
     or new.description is distinct from old.description
     or new.added_at <> old.added_at
     or new.actor_id <> old.actor_id
  then
    raise exception 'grant evidence reference is immutable' using errcode = '55000';
  end if;
  if old.removed_at is not null then
    raise exception 'grant evidence removal is final' using errcode = '55000';
  end if;
  return new;
end;
$$;

create trigger grant_evidence_history
  before update or delete on warranty.grant_evidence
  for each row execute function warranty.enforce_grant_evidence_history();

alter table warranty.grants enable row level security;
alter table warranty.grants force row level security;

create policy tenant_isolation on warranty.grants
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table warranty.grant_evidence enable row level security;
alter table warranty.grant_evidence force row level security;

create policy tenant_isolation on warranty.grant_evidence
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table warranty.idempotency_keys enable row level security;
alter table warranty.idempotency_keys force row level security;

create policy tenant_isolation on warranty.idempotency_keys
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
