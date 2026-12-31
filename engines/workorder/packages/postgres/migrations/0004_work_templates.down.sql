-- Revierte 0004 (solo desarrollo y tests): pierde las plantillas y la trazabilidad de las lineas.
-- El historial es solo de agregado: sus filas de plantillas quedan y la restriccion anterior vuelve
-- sin validar lo ya guardado.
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
