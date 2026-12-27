-- 0012 down · Quita ejecuciones de reclamo y la linea base de reservas; conserva resoluciones, reservas, reclamos y grants.
alter table warranty.grant_coverage_reservations
  drop column if exists executed_baseline;

drop table warranty.claim_executions;
drop function warranty.reject_claim_execution_mutation();
drop function warranty.enforce_claim_execution_line_snapshot();

create or replace function warranty.enforce_coverage_reservation_mutation() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'coverage reservations cannot be deleted' using errcode = '55000';
  end if;
  if new.company_id <> old.company_id
     or new.grant_id <> old.grant_id
     or new.claim_id <> old.claim_id
     or new.revision <> old.revision
     or new.line_id <> old.line_id
     or new.quantity <> old.quantity
     or new.created_at <> old.created_at
  then
    raise exception 'coverage reservation identity and quantity are immutable'
      using errcode = '55000';
  end if;
  if old.status <> 'active' then
    raise exception 'coverage reservation status is final' using errcode = '55000';
  end if;
  if new.status not in ('released', 'consumed') then
    raise exception 'coverage reservation can only transition from active to released or consumed'
      using errcode = '23514';
  end if;
  if new.released_at is null
     or new.released_actor_id is null
     or btrim(new.released_actor_id) = ''
     or new.release_reason is null
     or btrim(new.release_reason) = ''
  then
    raise exception 'coverage reservation release audit is required' using errcode = '23514';
  end if;
  if new.released_at < old.created_at then
    raise exception 'coverage reservation released_at cannot precede created_at'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
