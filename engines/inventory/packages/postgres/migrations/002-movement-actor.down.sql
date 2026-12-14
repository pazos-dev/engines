-- 002 · vuelta atras: la columna del actor se va con lo que tenga guardado.
--
-- Un `down` es destructivo y se sabe: el actor es auditoria y no se puede reconstruir de ningun otro
-- lado. Quien revierte una base con hechos ya registrados se queda sin ese dato.

alter table movement drop column actor_id;
