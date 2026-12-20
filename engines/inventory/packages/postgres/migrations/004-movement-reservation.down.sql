-- 004 · vuelta atras: la columna de la reserva consumida se va con lo que tenga guardado.
--
-- Un `down` es destructivo y se sabe: la reserva que el hecho declaro es parte del historial y no se
-- puede reconstruir de ningun otro lado. Quien revierte una base con hechos ya registrados se queda
-- sin ese dato.

alter table movement drop column reservation_id;
