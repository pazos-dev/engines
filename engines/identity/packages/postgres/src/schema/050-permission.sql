-- 050 · Catalogo de permisos (S17, D21, D28, D42).
--
-- Esta tabla es el espejo de lo que el host registro al construir el motor: las claves las conoce el
-- host, no el motor. `status` es lo que hace que retirar una clave no sea borrarla: `retired`
-- conserva sus asignaciones y deja de conceder (D21).
--
-- `replaces` es la clave retirada a la que esta entrada reemplaza (D28). No lleva clave foranea
-- contra si misma a proposito: una sincronizacion puede retirar y renombrar en el mismo lote, y el
-- orden de las dos escrituras no es parte del contrato del plan.

create table permission (
  key text primary key,
  status text not null default 'active',
  disableable boolean not null default true,
  replaces text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- La forma de `PermissionKey`: al menos dos segmentos, minusculas, digitos y guiones. La clave es
  -- un identificador persistido y no se normaliza en silencio (D35).
  constraint permission_key_ck check (
    char_length(key) <= 100 and key ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'
  ),
  constraint permission_status_ck check (status in ('active', 'retired')),
  constraint permission_replaces_ck check (replaces is null or replaces <> key)
);

create trigger permission_touch_updated_at
  before update on permission
  for each row
  execute function identity_touch_updated_at();
