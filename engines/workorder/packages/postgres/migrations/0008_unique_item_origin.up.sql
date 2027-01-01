-- 0008 · Una salida entra como cosa en una sola orden (S34): indice unico sobre el origen de las
-- entradas, que decide tambien bajo concurrencia. El reclamo es permanente: las entradas no se
-- borran, tampoco las de una orden cancelada. Los hechos materiales pueden repetir origen.
--
-- La migracion se niega, sin cambiar nada, si ya hay salidas recibidas mas de una vez: el motor no
-- elige cual entrada es la verdadera. Se ubican, con un rol que ignore RLS, con
--   select company_id, origin_order_id, origin_output_id, array_agg(order_id || '/' || id)
--     from workorder.order_items where origin_order_id is not null
--    group by 1, 2, 3 having count(*) > 1;
-- y se corrige el origen de las sobrantes antes de volver a correrla.
--
-- Recuperacion: si la migracion falla, el runner revierte la transaccion completa y no registra la
-- version; volver a correrla reintenta desde cero.

-- Sin FORCE el dueno ve las filas de todas las empresas; si la guarda falla, la transaccion lo
-- restituye. El ALTER bloquea la tabla, asi que nadie escribe entre la guarda y el indice.
alter table workorder.order_items no force row level security;

do $$
begin
  if exists (
    select 1 from workorder.order_items where origin_order_id is not null
     group by company_id, origin_order_id, origin_output_id having count(*) > 1
  ) then
    raise exception '0008_unique_item_origin no se puede aplicar: hay salidas que entraron como cosa mas de una vez; corregir esas entradas antes de migrar (consulta en el encabezado del archivo)';
  end if;
end $$;

create unique index order_items_origin_unique
  on workorder.order_items (company_id, origin_order_id, origin_output_id)
  where origin_order_id is not null;

alter table workorder.order_items force row level security;
