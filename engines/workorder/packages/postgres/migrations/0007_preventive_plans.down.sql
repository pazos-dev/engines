-- Revierte 0007 (solo desarrollo y tests) unicamente sin datos: se niega, antes de cambiar nada, si
-- hay planes, porque volver a aplicar 0007 no recupera sus lecturas ni lo ya generado. Sin planes no
-- hay versiones, lecturas, ocurrencias ni historial de planes.
--
-- Recuperacion con datos: seguir hacia adelante con una migracion compensatoria o, para volver a
-- 0006, restaurar el backup tomado antes de aplicar 0007 (se pierde lo escrito despues).

-- Sin FORCE el dueno ve las filas de todas las empresas; si la guarda falla, la transaccion lo
-- restituye. El ALTER bloquea la tabla, asi que nadie escribe entre la guarda y el borrado.
alter table workorder.preventive_plans no force row level security;

do $$
begin
  if exists (select 1 from workorder.preventive_plans) then
    raise exception '0007_preventive_plans no se puede revertir: hay planes que se perderian';
  end if;
end $$;

alter table workorder.history drop constraint history_subject_kind_check;
alter table workorder.history add constraint history_subject_kind_check
  check (subject_kind in ('order', 'intake', 'template')) not valid;
drop table workorder.preventive_occurrences;
drop table workorder.preventive_readings;
drop table workorder.preventive_plan_versions;
drop table workorder.preventive_plans;
drop table workorder.preventive_counters;
