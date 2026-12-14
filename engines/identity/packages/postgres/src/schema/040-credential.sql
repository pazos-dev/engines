-- 040 · Credencial (S8, S21, D34, D38).
--
-- Una sola credencial por usuario, y por eso el usuario es la clave primaria. `algorithm` existe
-- desde el primer dia: pasar a Argon2id es una fila distinta, no un cambio de forma (D38).
--
-- El hash entra tal como lo devolvio el puerto `PasswordHasher`, con sus parametros ya codificados
-- adentro. La base no lo interpreta ni lo compara.
--
-- D34 vive aca: el contador de intentos fallidos y `locked_until` son por credencial. El limite por
-- IP y por ruta es del borde.

create table credential (
  user_id uuid primary key references "user" (id),
  password_hash text not null,
  algorithm text not null default 'scrypt',
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now(),

  constraint credential_password_hash_ck check (char_length(password_hash) between 1 and 1024),
  constraint credential_algorithm_ck check (algorithm in ('scrypt', 'argon2id')),
  constraint credential_failed_attempts_ck check (failed_attempts >= 0)
);

create trigger credential_touch_updated_at
  before update on credential
  for each row
  execute function identity_touch_updated_at();
