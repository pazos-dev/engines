-- 110 · Invitacion (S15, D19, D30, D40).
--
-- El token crudo no entra a la base: llega su hash, y `unique (token_hash)` es la lectura de la
-- aceptacion por el enlace. Una base filtrada no entrega invitaciones usables (D39).
--
-- `role_ids` es el conjunto de roles que la membresia recibe al aceptar (S19). Es un `uuid[]` y no
-- una tabla de paso a proposito: la lista de tablas de D11 son trece, y la asignacion que si necesita
-- garantia de inquilino es la que queda escrita en `membership_role` al aceptar, con sus claves
-- compuestas. Una invitacion es un permiso todavia no ejercido, no una asignacion.
--
-- El cupo cuenta invitaciones pendientes (D19, S15), asi que hay un indice parcial por compania para
-- `PendingInvitationReader.countPendingByCompany` (L25).

create table invitation (
  id uuid primary key,
  company_id uuid not null references company (id),
  email text not null,
  email_normalized text generated always as (lower(btrim(email))) stored,
  token_hash text not null,
  status text not null default 'pending',
  role_ids uuid[] not null default '{}',
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  invited_by_user_id uuid references "user" (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- El correo se valida igual que el del usuario: al aceptar se busca el usuario por esta misma
  -- forma (D35, D40).
  constraint invitation_email_ck check (
    char_length(email) <= 254
    and email = lower(btrim(email))
    and email !~ '[[:space:]]'
    and email ~ '^[^@.]+(\.[^@.]+)*@[^@.]+(\.[^@.]+)+$'
  ),
  constraint invitation_status_ck check (
    status in ('pending', 'accepted', 'revoked', 'expired')
  ),
  constraint invitation_token_hash_uk unique (token_hash),
  constraint invitation_company_id_uk unique (company_id, id)
);

-- El cupo efectivo: pendientes y vigentes por compania (S7). `expires_at` entra en la clave y en el
-- predicado para que el conteo sea una lectura de indice sin traer vencidas.
create index invitation_pending_idx on invitation (company_id, expires_at) where status = 'pending';

-- La busqueda por correo dentro de una compania, que es como se decide si la invitacion crea
-- membresia o usuario nuevo (D40).
create index invitation_company_email_idx on invitation (company_id, email_normalized);

create trigger invitation_touch_updated_at
  before update on invitation
  for each row
  execute function identity_touch_updated_at();
