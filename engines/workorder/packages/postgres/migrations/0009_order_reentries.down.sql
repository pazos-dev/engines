-- Revierte 0009 (solo desarrollo y tests) unicamente sin datos: se niega, antes de cambiar nada, si
-- hay reingresos o salidas con origen declaradas como parte, porque volver a aplicar 0009 no los
-- recupera (las demas salidas se reponen solas).
--
-- Recuperacion con datos: seguir hacia adelante con una migracion compensatoria o, para volver a
-- 0008, restaurar el backup tomado antes de aplicar 0009 (se pierde lo escrito despues).

-- Sin FORCE el dueno ve las filas de todas las empresas; si la guarda falla, la transaccion lo
-- restituye. El ALTER bloquea la tabla, asi que nadie escribe entre la guarda y el borrado.
alter table workorder.order_reentries no force row level security;
alter table workorder.order_outputs no force row level security;

do $$
begin
  if exists (select 1 from workorder.order_reentries) then
    raise exception '0009_order_reentries no se puede revertir: hay reingresos que se perderian';
  end if;
  if exists (
    select 1 from workorder.order_outputs
     where not replaces_item and jsonb_array_length(item_ids) > 0
  ) then
    raise exception '0009_order_reentries no se puede revertir: hay partes declaradas que se perderian';
  end if;
end $$;

alter table workorder.order_outputs drop column replaces_item;
alter table workorder.order_outputs force row level security;
drop table workorder.order_reentries;
