-- 030 · Usuario (S1, D30, D41).
--
-- `user` es palabra reservada en PostgreSQL, asi que va entre comillas en todo el esquema.
--
-- El correo se guarda dos veces a proposito: `email` es el valor tal como lo produjo `Email`, y
-- `email_normalized` es una columna generada que el unico de D35 usa. Como `lower()` de un texto ya
-- recortado es inmutable, la base no puede quedar con un correo guardado en mayusculas y otro en
-- minusculas que rompan el unico sin romperse a la vista.
--
-- D41: dar de baja un usuario no lo borra. La anonimizacion reescribe `email` por una direccion no
-- ruteable con forma valida, y el historial de membresias queda intacto.

create table "user" (
  id uuid primary key,
  email text not null,
  email_normalized text generated always as (lower(btrim(email))) stored,
  status text not null default 'active',
  email_verified_at timestamptz,
  settings identity_settings,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- La forma se rechaza en la base porque es la que hace usable el unico: una direccion que ningun
  -- servidor toma ocuparia la clave para siempre (L13).
  constraint user_email_ck check (
    char_length(email) <= 254
    and email = lower(btrim(email))
    and email !~ '[[:space:]]'
    and email ~ '^[^@.]+(\.[^@.]+)*@[^@.]+(\.[^@.]+)+$'
  ),
  constraint user_status_ck check (status in ('active', 'suspended', 'deleted')),
  constraint user_email_normalized_uk unique (email_normalized)
);

create trigger user_touch_updated_at
  before update on "user"
  for each row
  execute function identity_touch_updated_at();
