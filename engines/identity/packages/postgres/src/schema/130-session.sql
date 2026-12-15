-- 130 · Sesion (S2, S7, D33, D39).
--
-- Token opaco con estado en servidor: revocar es escribir `revoked_at`, no esperar a que venza un
-- token firmado (D39). `unique (token_hash)` es la lectura de cada request, y el hash es lo unico que
-- se guarda.
--
-- S7 —una sola sesion activa por usuario— se respalda aca con un unico parcial, porque dos logins
-- simultaneos no pueden depender del orden de dos escrituras. El adaptador revoca la sesion viva que
-- encontro antes de insertar; una sesion vencida y sin revocar es una fila que el propio adaptador
-- tiene que cerrar antes del alta, y el puerto lo dice.
--
-- La ventana se guarda como dos instantes absolutos: `expires_at` (la ventana vigente, que la rotacion
-- corre hacia adelante) y `absolute_expires_at` (el tope de la cadena). `expires_at` nunca pasa el
-- tope, y el tope nunca pasa por detras de la ventana.
--
-- Como termina una fila —revocada por alguien o cerrada por vencimiento, y el predicado exacto del unico
-- parcial de S7— vive en `135-session-ending.sql`, el archivo siguiente de la creacion del esquema.

create table session (
  id uuid primary key,
  user_id uuid not null references "user" (id),
  company_id uuid not null references company (id),
  token_hash text not null,
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  absolute_expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),

  constraint session_token_hash_uk unique (token_hash),
  constraint session_window_ck check (
    expires_at > issued_at and absolute_expires_at >= expires_at
  ),
  constraint session_issuance_ck check (absolute_expires_at >= issued_at),
  -- S14: la compania activa de la sesion es una compania de la que el usuario es miembro.
  constraint session_membership_fk foreign key (company_id, user_id)
    references membership (company_id, user_id)
);

-- S7 en la base: como maximo una sesion viva por usuario.
create unique index session_single_live_uk on session (user_id) where revoked_at is null;

-- Revocar todas (D33) es un `UPDATE` por usuario, no un N+1 (L11).
create index session_user_idx on session (user_id);
