-- Revierte 0009 (solo desarrollo y tests) unicamente sin datos: se niega, antes de cambiar nada, si
-- hay reingresos, porque volver a aplicar 0009 no los recupera.
--
-- Recuperacion con datos: seguir hacia adelante con una migracion compensatoria o, para volver a
-- 0008, restaurar el backup tomado antes de aplicar 0009 (se pierde lo escrito despues).

-- Sin FORCE el dueno ve las filas de todas las empresas; si la guarda falla, la transaccion lo
-- restituye. El ALTER bloquea la tabla, asi que nadie escribe entre la guarda y el borrado.
alter table workorder.order_reentries no force row level security;

do $$
begin
  if exists (select 1 from workorder.order_reentries) then
    raise exception '0009_order_reentries no se puede revertir: hay reingresos que se perderian';
  end if;
end $$;

drop table workorder.order_reentries;
