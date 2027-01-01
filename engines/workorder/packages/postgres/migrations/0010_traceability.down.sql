-- Revierte 0010 (solo desarrollo y tests) unicamente sin datos que se perderian: se niega, antes de
-- cambiar nada, si hay rechazos o reversiones con referencia. La cobertura de las ejecuciones no se
-- pierde: volver a aplicar 0010 la deduce del historial.
--
-- Recuperacion con datos: seguir hacia adelante con una migracion compensatoria o, para volver a
-- 0009, restaurar el backup tomado antes de aplicar 0010 (se pierde lo escrito despues).

-- Sin FORCE el dueno ve las filas de todas las empresas; si la guarda falla, la transaccion lo
-- restituye. El ALTER bloquea la tabla, asi que nadie escribe entre la guarda y el borrado.
alter table workorder.material_facts no force row level security;

do $$
begin
  if exists (
    select 1 from workorder.material_facts where kind = 'rejected' or reverses_fact_id is not null
  ) then
    raise exception '0010_traceability no se puede revertir: hay referencias de consumo que se perderian';
  end if;
end $$;

alter table workorder.material_facts drop constraint material_facts_reversal_check;
alter table workorder.material_facts drop column reverses_fact_id;
alter table workorder.material_facts drop constraint material_facts_kind_check;
alter table workorder.material_facts add constraint material_facts_kind_check
  check (kind in ('used', 'discarded', 'returned'));
alter table workorder.material_facts force row level security;

alter table workorder.executions drop column authorization_id;
alter table workorder.executions drop column line_revision;
