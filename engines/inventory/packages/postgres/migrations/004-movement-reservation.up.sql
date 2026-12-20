-- 004 · el movimiento guarda la reserva que consume.
--
-- La columna nace nula y sin backfill: un movimiento sin reserva explicita es un hecho normal que el
-- registro salda por referencia cuando hay una sola abierta, y no hay forma de reconstruir cual se
-- eligio. Sin `not null` y sin default porque `null` es un valor del dato.

alter table movement add column reservation_id text;
