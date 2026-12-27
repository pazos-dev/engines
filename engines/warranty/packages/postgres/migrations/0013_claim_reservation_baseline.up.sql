-- 0013 · Linea base ejecutada absoluta e inmutable de reservas de cobertura, con backfill seguro.
--
-- Las reservas existentes reciben la suma canonica de ejecuciones efectivas
-- (greatest(occurred_at, recorded_at)) hasta created_at para el mismo grant/claim/linea; las
-- nuevas usan '0' por defecto. El trigger impide mutar la linea base y conserva las guardas
-- previas de identidad, cantidad, estado final, auditoria y tiempo de liberacion.
alter table warranty.grant_coverage_reservations
  add column executed_baseline text not null default '0',
  add constraint grant_coverage_reservations_baseline_check check (
    executed_baseline ~ '^[0-9]+(\.[0-9]{1,12})?$'
  );

drop trigger grant_coverage_reservations_guarded on warranty.grant_coverage_reservations;

update warranty.grant_coverage_reservations as r
   set executed_baseline = trim_scale(
     greatest(
       coalesce((
         select sum(e.quantity::numeric)
           from warranty.claim_executions as e
          where e.company_id = r.company_id
            and e.grant_id = r.grant_id
            and e.claim_id = r.claim_id
            and e.line_id = r.line_id
            and greatest(e.occurred_at, e.recorded_at) <= r.created_at
       ), 0::numeric),
       0::numeric
     )
   )::text;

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
     or new.executed_baseline <> old.executed_baseline
     or new.created_at <> old.created_at
  then
    raise exception 'coverage reservation identity, baseline and quantity are immutable'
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

create trigger grant_coverage_reservations_guarded
  before update or delete on warranty.grant_coverage_reservations
  for each row execute function warranty.enforce_coverage_reservation_mutation();
