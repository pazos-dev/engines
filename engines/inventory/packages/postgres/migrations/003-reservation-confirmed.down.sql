-- 003 · vuelta atras: la cantidad restante se pierde y el vocabulario vuelve sin `confirmed`.
--
-- Es destructivo y se sabe: si hay reservas confirmadas pasan a `active`, porque el esquema viejo
-- no conoce la confirmacion, y la cantidad restante de un consumo parcial se pierde con la columna.
-- Quien revierte una base con consumo parcial se queda sin ese dato.

update reservation set status = 'active' where status = 'confirmed';

drop index reservation_active_pair;
create index reservation_active_pair
  on reservation (company_id, article_id, warehouse_id)
  where status = 'active';

alter table reservation drop constraint reservation_remaining_quantity_status;
alter table reservation drop constraint reservation_remaining_quantity_range;
alter table reservation drop column remaining_quantity;

alter table reservation drop constraint reservation_status_check;
alter table reservation add constraint reservation_status_check
  check (status in ('active', 'consumed', 'released', 'expired'));
