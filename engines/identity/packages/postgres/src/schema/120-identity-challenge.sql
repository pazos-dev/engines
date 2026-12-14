-- 120 · Desafio de identidad (D31, D32).
--
-- Una tabla para los dos propositos y ninguna logica compartida: verificar el correo y recuperar la
-- contrasena guardan la misma forma.
--
-- `IdentityChallenge` no tiene id: el agregado es el token, su proposito y su estado, y para quien se
-- emitio es una relacion de la tabla. Por eso la clave primaria es el par `(token_hash, purpose)` y
-- no un id que el core nunca decidio. Ese par es ademas el indice de la unica lectura del puerto,
-- `findByTokenHash(tokenHash, purpose)`.
--
-- `deleteByUserAndPurpose` borra los desafios del usuario al emitir uno nuevo; el indice por usuario
-- y proposito es el de esa escritura.

create table identity_challenge (
  user_id uuid not null references "user" (id),
  token_hash text not null,
  purpose text not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now(),

  constraint identity_challenge_pk primary key (token_hash, purpose),
  constraint identity_challenge_purpose_ck check (purpose in ('verify_email', 'reset_password'))
);

create index identity_challenge_user_idx on identity_challenge (user_id, purpose);
