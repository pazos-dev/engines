-- 002 · el movimiento guarda quien lo hizo.
--
-- La columna nace nula y sin backfill: lo ya registrado es un hecho del sistema hasta que alguien
-- sepa quien lo hizo, y no hay otra respuesta que darle a la auditoria. Sin `not null` y sin default
-- porque `null` es un valor del dato, no un hueco que haya que llenar.

alter table movement add column actor_id text;
