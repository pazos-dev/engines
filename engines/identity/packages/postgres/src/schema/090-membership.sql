-- 090 · Membresia: el vinculo N:M de S2 (D3).
--
-- `unique (company_id, user_id)` es el de D35: un usuario tiene una sola membresia por compania, y
-- la carrera entre dos altas simultaneas la resuelve la base, no el caso de uso.
--
-- `unique (company_id, id)` es el destino de la clave foranea compuesta de `membership_role`.
--
-- No hay `ON DELETE CASCADE` en ninguna clave de identidad (D41): quien opero no se borra, se da de
-- baja. El estado `removed` es una fila, no una ausencia.

create table membership (
  id uuid primary key,
  company_id uuid not null references company (id),
  user_id uuid not null references "user" (id),
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint membership_status_ck check (status in ('active', 'suspended', 'removed')),
  constraint membership_company_id_uk unique (company_id, id),
  constraint membership_company_user_uk unique (company_id, user_id)
);

-- El cupo efectivo (D19, D26) es un `COUNT` por compania y estado; este indice es el que lo deja en
-- una lectura de indice y no en un recorrido de la tabla (L11, L25).
create index membership_company_status_idx on membership (company_id, status);

-- Las companias de un usuario, que es lo que necesita el cambio de compania activa (T10).
create index membership_user_id_idx on membership (user_id);

create trigger membership_touch_updated_at
  before update on membership
  for each row
  execute function identity_touch_updated_at();
