-- 0003 · Endurece la inmutabilidad de grants (fechas e importaciones historicas) y el indice
-- por sellable. Migracion forward para bases que ya aplicaron 0002; conserva datos y trigger.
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
  then
    raise exception 'grant immutable fields cannot change' using errcode = '55000';
  end if;
  return new;
end;
$$;

drop index warranty.grants_sellable_idx;
create index grants_sellable_idx on warranty.grants (company_id, sellable_id, subject_kind, id);
