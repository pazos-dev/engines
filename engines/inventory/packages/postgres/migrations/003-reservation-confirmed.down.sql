-- 003 · vuelta atras: el vocabulario vuelve sin `confirmed` y la cantidad restante se pierde.
--
-- La guarda de arriba impide revertir una base con reservas confirmadas o con una restante distinta
-- de la que el esquema viejo asume (`quantity` para activas y vencidas, cero para cerradas): bajar
-- la migracion perderia la confirmacion o el consumo parcial. Una base limpia se revierte entera.

do $$
begin
  if exists (
    select 1
      from reservation
     where status = 'confirmed'
        or remaining_quantity <> case when status in ('active', 'expired') then quantity else 0 end
  ) then
    raise exception 'la migracion 003-reservation-confirmed no se puede revertir: hay reservas confirmadas o con consumo parcial que el esquema anterior perderia';
  end if;
end $$;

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
