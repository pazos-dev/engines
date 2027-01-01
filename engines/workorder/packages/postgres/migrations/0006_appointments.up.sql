-- 0006 · Agenda (S27, R8): turnos [starts_at, ends_at) de un tecnico, ligados a una orden o a una
-- linea. La exclusion con `btree_gist` impide que dos turnos no cancelados del mismo tecnico de la
-- misma empresa se pisen, tambien bajo concurrencia. Un turno no se borra y uno realizado o
-- cancelado no cambia. La posicion del listado sale de un contador por empresa bloqueado hasta
-- confirmar, como en las plantillas. Los grants del rol de aplicacion (select, insert y update
-- sobre appointment_counters y appointments) los administra el host.
--
-- `btree_gist` es una extension de confianza: la crea el dueno de la base y puede compartirse con
-- otros motores, por eso el down no la borra.
--
-- Recuperacion: si la migracion falla, el runner revierte la transaccion completa y no registra la
-- version; volver a correrla reintenta desde cero.

create extension if not exists btree_gist;

create table workorder.appointment_counters (
  company_id text not null primary key,
  last_position bigint not null check (last_position >= 1)
);

create table workorder.appointments (
  company_id text not null,
  id text not null,
  order_id text not null,
  line_id text,
  technician_id text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  during tstzrange generated always as (tstzrange(starts_at, ends_at, '[)')) stored,
  place text not null,
  status text not null check (status in ('scheduled', 'done', 'cancelled')),
  cancel_reason text,
  cancelled_by text,
  cancelled_at timestamptz,
  version integer not null check (version >= 1),
  created_by text not null,
  created_at timestamptz not null,
  position bigint not null check (position >= 1),
  primary key (company_id, id),
  unique (company_id, position),
  foreign key (company_id, order_id) references workorder.orders (company_id, id),
  -- Sin linea la clave no se comprueba; la de la orden si.
  foreign key (company_id, order_id, line_id)
    references workorder.order_lines (company_id, order_id, id),
  check (ends_at > starts_at),
  check (num_nonnulls(cancel_reason, cancelled_by, cancelled_at)
         = case when status = 'cancelled' then 3 else 0 end),
  constraint appointments_technician_exclusion exclude using gist (
    company_id with =,
    technician_id with =,
    during with &&
  ) where (status <> 'cancelled')
);

create index appointments_order_idx on workorder.appointments (company_id, order_id, position);
create index appointments_technician_idx
  on workorder.appointments (company_id, technician_id, position);

create function workorder.reject_appointment_change() returns trigger
language plpgsql as $$
begin
  if old.status <> 'scheduled'
     or (new.company_id, new.id, new.order_id, new.line_id, new.technician_id, new.created_by,
         new.created_at, new.position)
        is distinct from
        (old.company_id, old.id, old.order_id, old.line_id, old.technician_id, old.created_by,
         old.created_at, old.position) then
    raise exception 'workorder.appointments: a settled appointment and its identity are append-only'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger appointments_settled before update on workorder.appointments
  for each row execute function workorder.reject_appointment_change();
create trigger appointments_no_delete before delete on workorder.appointments
  for each row execute function workorder.reject_row_mutation();

do $$
declare
  business_table text;
begin
  foreach business_table in array array['appointment_counters', 'appointments'] loop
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
