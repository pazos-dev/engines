-- 0005 · Tiempo trabajado (S26, R8): una carga por cronometro o a mano, sobre una linea y un
-- tecnico. Una carga no se borra, lo medido queda fijo al cortarla y sus correcciones solo se
-- agregan. `counted_ms` es lo cerrado que cuenta (lo medido o la ultima correccion) y `open_since`
-- el comienzo del periodo que corre, para sumar totales sin leer cada periodo. La posicion del
-- listado sale de un contador por empresa bloqueado hasta confirmar, como en las plantillas. Los
-- grants del rol de aplicacion (select, insert y update sobre time_counters y time_entries; select
-- e insert sobre time_corrections) los administra el host.
--
-- Recuperacion: si la migracion falla, el runner revierte la transaccion completa y no registra la
-- version; volver a correrla reintenta desde cero.

create table workorder.time_counters (
  company_id text not null primary key,
  last_position bigint not null check (last_position >= 1)
);

create table workorder.time_entries (
  company_id text not null,
  id text not null,
  order_id text not null,
  line_id text not null,
  technician_id text not null,
  source text not null check (source in ('stopwatch', 'manual')),
  status text not null check (status in ('running', 'paused', 'stopped')),
  version integer not null check (version >= 1),
  periods jsonb not null check (jsonb_typeof(periods) = 'array'),
  counted_ms bigint not null check (counted_ms >= 0),
  open_since timestamptz,
  created_by text not null,
  created_at timestamptz not null,
  position bigint not null check (position >= 1),
  primary key (company_id, id),
  unique (company_id, position),
  foreign key (company_id, order_id, line_id)
    references workorder.order_lines (company_id, order_id, id),
  check ((status = 'running') = (open_since is not null)),
  check (source = 'stopwatch' or status = 'stopped')
);

create index time_entries_order_idx on workorder.time_entries (company_id, order_id, position);
create index time_entries_technician_idx
  on workorder.time_entries (company_id, technician_id, position);

create table workorder.time_corrections (
  company_id text not null,
  entry_id text not null,
  number integer not null check (number >= 1),
  periods jsonb not null check (jsonb_typeof(periods) = 'array'),
  reason text not null,
  actor_id text not null,
  at timestamptz not null,
  primary key (company_id, entry_id, number),
  foreign key (company_id, entry_id) references workorder.time_entries (company_id, id)
);

create function workorder.reject_time_entry_change() returns trigger
language plpgsql as $$
begin
  if (new.company_id, new.id, new.order_id, new.line_id, new.technician_id, new.source,
      new.created_by, new.created_at, new.position)
     is distinct from
     (old.company_id, old.id, old.order_id, old.line_id, old.technician_id, old.source,
      old.created_by, old.created_at, old.position)
     or (old.status = 'stopped'
         and (new.status, new.periods) is distinct from (old.status, old.periods)) then
    raise exception 'workorder.time_entries: the measured time is append-only'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger time_entries_measured_time before update on workorder.time_entries
  for each row execute function workorder.reject_time_entry_change();
create trigger time_entries_no_delete before delete on workorder.time_entries
  for each row execute function workorder.reject_row_mutation();
create trigger time_corrections_append_only before update or delete on workorder.time_corrections
  for each row execute function workorder.reject_row_mutation();

do $$
declare
  business_table text;
begin
  foreach business_table in array array['time_counters', 'time_entries', 'time_corrections'] loop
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
