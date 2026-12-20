-- 003 · reserva confirmada y cantidad restante para el consumo parcial.
--
-- El estado confirmado retiene existencia y sale del barrido; la columna remaining_quantity guarda
-- lo que la reserva todavia compromete. El backfill es seguro: con el vocabulario viejo solo
-- `active` retenia stock, asi que las demas filas nacen cerradas en cero.

alter table reservation add column remaining_quantity integer;

update reservation
   set remaining_quantity = case when status = 'active' then quantity else 0 end;

alter table reservation alter column remaining_quantity set not null;

alter table reservation drop constraint reservation_status_check;
alter table reservation add constraint reservation_status_check
  check (status in ('active', 'confirmed', 'consumed', 'released', 'expired'));

alter table reservation add constraint reservation_remaining_quantity_range
  check (remaining_quantity >= 0 and remaining_quantity <= quantity);
alter table reservation add constraint reservation_remaining_quantity_status
  check (
    (status in ('active', 'confirmed') and remaining_quantity > 0)
    or (status in ('consumed', 'released') and remaining_quantity = 0)
    or status = 'expired'
  );

drop index reservation_active_pair;
create index reservation_active_pair
  on reservation (company_id, article_id, warehouse_id)
  where status in ('active', 'confirmed');
