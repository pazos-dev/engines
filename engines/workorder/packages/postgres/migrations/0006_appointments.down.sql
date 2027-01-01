-- Revierte 0006 (solo desarrollo y tests) unicamente sin datos: se niega, antes de cambiar nada, si
-- hay turnos, porque volver a aplicar 0006 no los recupera. La extension btree_gist queda: puede
-- usarla otro esquema.
--
-- Recuperacion con datos: seguir hacia adelante con una migracion compensatoria o, para volver a
-- 0005, restaurar el backup tomado antes de aplicar 0006 (se pierde lo escrito despues).

-- Sin FORCE el dueno ve las filas de todas las empresas; si la guarda falla, la transaccion lo
-- restituye. El ALTER bloquea la tabla, asi que nadie escribe entre la guarda y el borrado.
alter table workorder.appointments no force row level security;

do $$
begin
  if exists (select 1 from workorder.appointments) then
    raise exception '0006_appointments no se puede revertir: hay turnos que se perderian';
  end if;
end $$;

drop table workorder.appointments;
drop table workorder.appointment_counters;
drop function workorder.reject_appointment_change();
