-- 0014 down · Restaura los contratos previos de ejecuciones y grants y quita solo las
-- transferencias de reemplazo, su guarda de inmutabilidad y la procedencia de la sucesora.
drop table warranty.claim_coverage_transfers;
drop function warranty.reject_claim_coverage_transfer_mutation();
drop function warranty.enforce_claim_coverage_transfer_consistency();

drop trigger grants_replacement_provenance_guard on warranty.grants;
drop function warranty.enforce_replacement_grant_provenance();
alter table warranty.grants drop constraint grants_replacement_origin_check;
alter table warranty.grants drop constraint grants_replacement_provenance_shape_check;
alter table warranty.grants drop column replacement_provenance;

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

alter table warranty.claim_executions
  drop constraint claim_executions_reference_contract_check;
alter table warranty.claim_executions
  add constraint claim_executions_reference_contract_check check (
    (kind = 'repair' and reference_source = 'workorder'
      and reference_resource_type = 'work-order')
    or (kind = 'refund' and reference_source = 'billing'
      and reference_resource_type = 'refund-confirmation')
    or (kind = 'other' and reference_source = 'host'
      and reference_resource_type = 'evidence')
  );

alter table warranty.claim_executions
  drop constraint claim_executions_effect_kind_check;
alter table warranty.claim_executions
  add constraint claim_executions_effect_kind_check check (
    (kind = 'repair' and effect = 'preserve')
    or (kind in ('refund', 'other') and effect in ('preserve', 'terminate'))
  );

alter table warranty.claim_executions
  drop constraint claim_executions_kind_check;
alter table warranty.claim_executions
  add constraint claim_executions_kind_check check (
    kind in ('repair', 'refund', 'other')
  );

create or replace function warranty.enforce_claim_execution_line_snapshot() returns trigger
language plpgsql as $$
declare
  expected_kind text;
  expected_effect text;
begin
  if new.kind not in ('repair', 'refund', 'other') then
    return new;
  end if;
  if not (
    (new.kind = 'repair' and new.effect = 'preserve')
    or (new.kind in ('refund', 'other') and new.effect in ('preserve', 'terminate'))
  ) then
    return new;
  end if;
  select kind, effect into expected_kind, expected_effect
    from warranty.claim_resolution_lines
   where company_id = new.company_id
     and claim_id = new.claim_id
     and revision = new.revision
     and line_id = new.line_id;
  if not found then
    return new;
  end if;
  if new.kind <> expected_kind or new.effect <> expected_effect then
    raise exception 'claim execution kind and effect must match its resolution line'
      using errcode = '55000';
  end if;
  return new;
end;
$$;
