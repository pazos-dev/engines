-- 060 · Rol (D17, S6, S13).
--
-- Un rol pertenece siempre a una compania: no hay roles globales ni herencia. `name_normalized` es
-- una columna generada para el unico de D35 —`role(company_id, nombre_normalizado)`— porque dos
-- roles de la misma compania que solo difieren en mayusculas son el mismo rol para quien los elige.
--
-- `unique (company_id, id)` no es decorativo: es el destino de la clave foranea compuesta de
-- `membership_role` y `role_permission`. Sin el, la base no puede comprobar que el rol y la
-- membresia son de la misma compania.

create table role (
  id uuid primary key,
  company_id uuid not null references company (id),
  name text not null,
  name_normalized text generated always as (lower(btrim(name))) stored,
  is_system boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint role_name_ck check (char_length(btrim(name)) between 1 and 63),
  constraint role_company_id_uk unique (company_id, id),
  constraint role_company_name_uk unique (company_id, name_normalized)
);

create trigger role_touch_updated_at
  before update on role
  for each row
  execute function identity_touch_updated_at();
