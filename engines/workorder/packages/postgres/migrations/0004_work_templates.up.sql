-- 0004 · Plantillas de trabajo (S25): la plantilla solo cambia para retirarse y sus versiones solo
-- se agregan; nada se borra. Las lineas copiadas anotan la plantilla y la version de las que salen.
-- El historial admite plantillas como sujeto. Los grants del rol de aplicacion (select, insert y
-- update sobre work_templates; select e insert sobre work_template_versions) los administra el host.
--
-- Recuperacion: si la migracion falla, el runner revierte la transaccion completa y no registra la
-- version; volver a correrla reintenta desde cero.

create table workorder.work_templates (
  company_id text not null,
  id text not null,
  retired_at timestamptz,
  retired_by text,
  seq bigint generated always as identity,
  primary key (company_id, id),
  check ((retired_at is null) = (retired_by is null))
);

create index work_templates_list_idx on workorder.work_templates (company_id, seq);

create table workorder.work_template_versions (
  company_id text not null,
  template_id text not null,
  version integer not null check (version >= 1),
  name text not null,
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and lines <> '[]'),
  actor_id text not null,
  at timestamptz not null,
  primary key (company_id, template_id, version),
  foreign key (company_id, template_id) references workorder.work_templates (company_id, id)
);

create trigger work_templates_no_delete before delete on workorder.work_templates
  for each row execute function workorder.reject_row_mutation();
create trigger work_template_versions_append_only
  before update or delete on workorder.work_template_versions
  for each row execute function workorder.reject_row_mutation();

alter table workorder.order_lines
  add column template_id text,
  add column template_version integer,
  add column estimated_minutes bigint check (estimated_minutes > 0),
  add constraint order_lines_template_check
    check ((template_id is null) = (template_version is null)),
  add constraint order_lines_estimate_check
    check (estimated_minutes is null or template_id is not null),
  add constraint order_lines_template_fkey
    foreign key (company_id, template_id, template_version)
    references workorder.work_template_versions (company_id, template_id, version);

alter table workorder.history drop constraint history_subject_kind_check;
alter table workorder.history add constraint history_subject_kind_check
  check (subject_kind in ('order', 'intake', 'template'));

do $$
declare
  business_table text;
begin
  foreach business_table in array array['work_templates', 'work_template_versions'] loop
    execute format('alter table workorder.%I enable row level security', business_table);
    execute format('alter table workorder.%I force row level security', business_table);
    execute format(
      'create policy tenant_isolation on workorder.%I for all
         using (company_id = current_setting(''app.company_id'', true))
         with check (company_id = current_setting(''app.company_id'', true))',
      business_table);
  end loop;
end
$$;
