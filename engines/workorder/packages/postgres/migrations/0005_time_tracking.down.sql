-- Revierte 0005 (solo desarrollo y tests) unicamente sin datos: se niega, antes de cambiar nada, si
-- hay cargas de tiempo, porque volver a aplicar 0005 no las recupera.
--
-- Recuperacion con datos: seguir hacia adelante con una migracion compensatoria o, para volver a
-- 0004, restaurar el backup tomado antes de aplicar 0005 (se pierde lo escrito despues).

-- Sin FORCE el dueno ve las filas de todas las empresas; si la guarda falla, la transaccion lo
-- restituye. El ALTER bloquea la tabla, asi que nadie escribe entre la guarda y el borrado.
alter table workorder.time_entries no force row level security;

do $$
begin
  if exists (select 1 from workorder.time_entries) then
    raise exception '0005_time_tracking no se puede revertir: hay tiempo cargado que se perderia';
  end if;
end $$;

drop table workorder.time_corrections;
drop table workorder.time_entries;
drop table workorder.time_counters;
drop function workorder.reject_time_entry_change();
