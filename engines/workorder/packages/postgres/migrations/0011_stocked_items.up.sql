-- 0011 · Una unidad esta en un solo lugar (S35): la entrada destinada a stock en un cierre queda
-- marcada (`order_items.stocked`), como las salidas, y no cambia aunque la orden se reabra.
--
-- Las entradas anteriores se marcan si su destino vigente es `to_stock` y se registro antes de algun
-- cierre de la orden. Un destino a stock cambiado despues de reabrir, antes de esta migracion, no se
-- puede reconstruir y queda sin marca.
--
-- Recuperacion: si la migracion falla, el runner revierte la transaccion completa y no registra la
-- version; volver a correrla reintenta desde cero.

alter table workorder.order_items add column stocked boolean not null default false;

-- Sin FORCE el dueno ve las filas de todas las empresas; la transaccion lo restituye si algo falla.
alter table workorder.order_items no force row level security;
alter table workorder.order_closures no force row level security;
update workorder.order_items i set stocked = true
 where i.destination->>'kind' = 'to_stock'
   and exists (
     select 1 from workorder.order_closures c
      where c.company_id = i.company_id and c.order_id = i.order_id
        and extract(epoch from c.at) * 1000 >= (i.destination->>'at')::numeric
   );
alter table workorder.order_closures force row level security;
alter table workorder.order_items force row level security;

alter table workorder.order_items add constraint order_items_stocked_check
  check (not stocked or coalesce(destination->>'kind' = 'to_stock', false));
