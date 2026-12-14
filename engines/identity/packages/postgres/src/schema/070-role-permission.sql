-- 070 · Permisos de un rol (D17, D35).
--
-- La clave foranea compuesta `(company_id, role_id)` es la mitad de D35 que impide que una fila
-- apunte a un rol de otra compania aunque el id sea correcto.
--
-- El unico es `(role_id, permission_key)`: una clave se asigna una vez por rol. `company_id` no
-- forma parte del unico porque el rol ya es unico por compania y agregarlo solo alargaria la clave.

create table role_permission (
  company_id uuid not null,
  role_id uuid not null,
  permission_key text not null references permission (key),
  created_at timestamptz not null default now(),

  constraint role_permission_pk primary key (role_id, permission_key),
  constraint role_permission_role_fk
    foreign key (company_id, role_id) references role (company_id, id)
);
