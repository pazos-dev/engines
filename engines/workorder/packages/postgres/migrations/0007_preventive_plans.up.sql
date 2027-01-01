-- 0007 · Mantenimiento preventivo (S28, R8): planes versionados, lecturas de uso y ocurrencias. Un
-- plan solo cambia para desactivarse; versiones, lecturas y ocurrencias solo se agregan. Cada
-- ocurrencia es unica por empresa, plan y vencimiento o umbral, sin depender de la version: generar
-- dos veces no duplica la orden aunque las claves idempotentes hayan vencido. El historial admite
-- planes como sujeto. La posicion del listado sale de un contador por empresa bloqueado hasta
-- confirmar, como en las plantillas. Los grants del rol de aplicacion (select, insert y update
-- sobre preventive_counters y preventive_plans; select e insert sobre preventive_plan_versions,
-- preventive_readings y preventive_occurrences) los administra el host.
--
-- Recuperacion: si la migracion falla, el runner revierte la transaccion completa y no registra la
-- version; volver a correrla reintenta desde cero.

create table workorder.preventive_counters (
  company_id text not null primary key,
  last_position bigint not null check (last_position >= 1)
);

create table workorder.preventive_plans (
  company_id text not null,
  id text not null,
  deactivated_at timestamptz,
  deactivated_by text,
  position bigint not null check (position >= 1),
  primary key (company_id, id),
  unique (company_id, position),
  check ((deactivated_at is null) = (deactivated_by is null))
);

create table workorder.preventive_plan_versions (
  company_id text not null,
  plan_id text not null,
  version integer not null check (version >= 1),
  content jsonb not null check (jsonb_typeof(content) = 'object'),
  actor_id text not null,
  at timestamptz not null,
  primary key (company_id, plan_id, version),
  foreign key (company_id, plan_id) references workorder.preventive_plans (company_id, id)
);

create table workorder.preventive_readings (
  company_id text not null,
  plan_id text not null,
  sequence bigint not null check (sequence >= 1),
  value numeric not null check (value >= 0),
  actor_id text not null,
  at timestamptz not null,
  primary key (company_id, plan_id, sequence),
  foreign key (company_id, plan_id) references workorder.preventive_plans (company_id, id)
);

create table workorder.preventive_occurrences (
  company_id text not null,
  plan_id text not null,
  sequence bigint not null check (sequence >= 1),
  kind text not null check (kind in ('calendar', 'usage')),
  due_date date,
  first_due_date date,
  threshold numeric,
  first_threshold numeric,
  covered bigint not null check (covered >= 1),
  plan_version integer not null,
  order_id text not null,
  actor_id text not null,
  at timestamptz not null,
  primary key (company_id, plan_id, sequence),
  -- Los nulos no chocan: cada unica vale para su tipo.
  unique (company_id, plan_id, due_date),
  unique (company_id, plan_id, threshold),
  -- Una orden agrupa a lo sumo una ocurrencia de cada tipo (R8).
  unique (company_id, order_id, kind),
  foreign key (company_id, plan_id, plan_version)
    references workorder.preventive_plan_versions (company_id, plan_id, version),
  foreign key (company_id, order_id) references workorder.orders (company_id, id),
  check (num_nonnulls(due_date, first_due_date) = case when kind = 'calendar' then 2 else 0 end),
  check (num_nonnulls(threshold, first_threshold) = case when kind = 'usage' then 2 else 0 end)
);

create trigger preventive_plans_no_delete before delete on workorder.preventive_plans
  for each row execute function workorder.reject_row_mutation();

do $$
declare
  business_table text;
begin
  foreach business_table in array
    array['preventive_plan_versions', 'preventive_readings', 'preventive_occurrences']
  loop
    execute format(
      'create trigger %I before update or delete on workorder.%I
         for each row execute function workorder.reject_row_mutation()',
      business_table || '_append_only', business_table);
  end loop;

  foreach business_table in array array['preventive_counters', 'preventive_plans',
    'preventive_plan_versions', 'preventive_readings', 'preventive_occurrences']
  loop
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

alter table workorder.history drop constraint history_subject_kind_check;
alter table workorder.history add constraint history_subject_kind_check
  check (subject_kind in ('order', 'intake', 'template', 'preventive_plan'));
