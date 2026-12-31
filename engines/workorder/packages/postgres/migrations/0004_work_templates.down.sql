-- Revierte 0004 (solo desarrollo y tests) unicamente sin datos: se niega, antes de cambiar nada, si
-- hay plantillas o lineas con plantilla o duracion estimada, porque volver a aplicar 0004 no los
-- recupera. El historial es solo de agregado: sus filas de plantillas quedan y la restriccion
-- anterior vuelve sin validar lo ya guardado.
--
-- Recuperacion con datos: seguir hacia adelante con una migracion compensatoria o, para volver a
-- 0003, restaurar el backup tomado antes de aplicar 0004 (se pierde lo escrito despues).

-- Sin FORCE el dueno ve las filas de todas las empresas; si la guarda falla, la transaccion lo
-- restituye. El ALTER bloquea las tablas, asi que nadie escribe entre la guarda y el borrado.
alter table workorder.work_templates no force row level security;
alter table workorder.order_lines no force row level security;

do $$
begin
  if exists (select 1 from workorder.work_templates)
     or exists (
       select 1 from workorder.order_lines
        where template_id is not null
           or template_version is not null
           or estimated_minutes is not null
     ) then
    raise exception '0004_work_templates no se puede revertir: hay plantillas o datos de plantilla en lineas que se perderian';
  end if;
end $$;

alter table workorder.order_lines force row level security;

alter table workorder.history drop constraint history_subject_kind_check;
alter table workorder.history add constraint history_subject_kind_check
  check (subject_kind in ('order', 'intake')) not valid;
alter table workorder.order_lines
  drop constraint order_lines_template_fkey,
  drop constraint order_lines_estimate_check,
  drop constraint order_lines_template_check,
  drop column estimated_minutes,
  drop column template_version,
  drop column template_id;
drop table workorder.work_template_versions;
drop table workorder.work_templates;
drop table workorder.template_counters;
