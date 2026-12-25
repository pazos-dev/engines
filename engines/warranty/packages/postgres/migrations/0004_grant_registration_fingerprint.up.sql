-- 0004 · Fingerprint inmutable del alta de la garantia.
-- Guarda el fingerprint original para que los reintentos idempotentes no dependan de cambios
-- posteriores de evidencia; las filas previas quedan en null y el comando aplica fallback.
alter table warranty.grants
  add column registration_fingerprint text
  check (registration_fingerprint is null or registration_fingerprint ~ '^[0-9a-f]{64}$');

create or replace function warranty.reject_grant_mutation() returns trigger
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
     or new.occurred_at is distinct from old.occurred_at
     or new.starts_at is distinct from old.starts_at
     or new.ends_at is distinct from old.ends_at
     or new.historical_state is distinct from old.historical_state
     or new.historical_fact_verified is distinct from old.historical_fact_verified
     or new.producer is distinct from old.producer
     or new.fact_kind is distinct from old.fact_kind
     or new.fact_id is distinct from old.fact_id
     or new.source_document_id is distinct from old.source_document_id
     or new.source_line_id is distinct from old.source_line_id
     or new.source_unit_id is distinct from old.source_unit_id
     or new.actor_id is distinct from old.actor_id
     or new.reason is distinct from old.reason
     or new.registration_fingerprint is distinct from old.registration_fingerprint
  then
    raise exception 'grant immutable fields cannot change' using errcode = '55000';
  end if;
  return new;
end;
$$;
