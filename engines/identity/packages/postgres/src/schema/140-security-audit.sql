-- 140 · Auditoria de seguridad (D37).
--
-- La escribe el adaptador con una entrada cerrada de `AuditEntry`: accion, recurso, actor, compania,
-- instante y los campos que cambiaron. No hay `payload` libre, ni un `metadata` abierto: un campo
-- libre es donde terminan las contrasenas y los tokens.
--
-- `actor_user_id` y `company_id` son opcionales porque hay actos sin uno de los dos: un login fallido
-- no tiene actor probado ni compania, y es justamente el acto que mas interesa auditar.
--
-- La clave es un `bigint` de identidad y no un uuid: el core no le da identidad a la entrada, y un
-- registro de solo agregado no necesita que el host invente un id para poder escribir historia.
--
-- Las dos claves foraneas no llevan cascada (D41): un usuario o una compania que opero no se puede
-- borrar mientras tenga historia de auditoria, que es exactamente lo que D41 pide.

create table security_audit (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  actor_user_id uuid references "user" (id),
  company_id uuid references company (id),
  action text not null,
  resource_type text not null,
  resource_id text not null,
  changes jsonb,

  constraint security_audit_action_ck check (char_length(action) between 1 and 100),
  constraint security_audit_resource_ck check (
    char_length(resource_type) between 1 and 100 and char_length(resource_id) between 1 and 200
  ),
  -- La lista de campos que cambiaron es una lista, no un objeto libre: cada entrada es
  -- `{field, from?, to?}` y el adaptador no tiene donde meter un secreto.
  constraint security_audit_changes_ck check (
    changes is null or jsonb_typeof(changes) = 'array'
  )
);

-- Las dos lecturas de la auditoria: la de una compania y la de un actor, las dos por instante.
create index security_audit_company_idx on security_audit (company_id, occurred_at desc);
create index security_audit_actor_idx on security_audit (actor_user_id, occurred_at desc);
