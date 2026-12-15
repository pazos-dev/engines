-- 080 · Permisos que una compania desactivo (S17, D21, D35).
--
-- Desactivar no borra: agrega una fila. Habilitar la quita y el permiso vuelve a conceder sin perder
-- ninguna asignacion de rol, que es la razon de existir de esta tabla frente a un `delete`.
--
-- El unico `(company_id, permission_key)` es el que hace que desactivar dos veces la misma clave en
-- la misma compania sea la misma fila y no dos.

create table company_disabled_permission (
  company_id uuid not null references company (id),
  permission_key text not null references permission (key),
  disabled_at timestamptz not null default now(),
  disabled_by_user_id uuid references "user" (id),

  constraint company_disabled_permission_pk primary key (company_id, permission_key)
);
