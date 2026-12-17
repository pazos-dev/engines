-- Enunciados de compatibilidad declarados por un artículo (S11 del adaptador).
--
-- `declared_at` no es una fecha: es el orden de alta, el mismo que respeta el adaptador
-- en memoria al devolver los enunciados de un artículo. La firma es del hecho completo y
-- va en `jsonb`: comparar listas con `text` exige un separador, y cualquier separador
-- puede aparecer en un valor. Lo que se indexa es su resumen `sha256`, de tamaño fijo: el
-- `jsonb` entero no entra en el techo del btree y un objetivo largo nunca llegaría a
-- guardarse. La igualdad exacta la hace el adaptador, que compara la firma completa.
-- `target_count` es cuántos pares exige el enunciado, y el enunciado es inmutable: con
-- ese número la lectura por equipo cuenta en vez de recorrer.
--
-- `company_id` es parte de la identidad y del aislamiento (S6): la firma es única por
-- compañía y las claves foráneas compuestas comparten la columna de la fila.

create table compatibilities (
  company_id text not null,
  id text not null,
  article_id text not null,
  effect text not null check (effect in ('include', 'exclude')),
  signature jsonb not null,
  signature_hash text not null,
  target_count integer not null,
  declared_at bigserial not null,
  primary key (company_id, id),
  constraint compatibilities_signature_hash_key unique (company_id, signature_hash)
);

create table compatibility_targets (
  company_id text not null,
  compatibility_id text not null,
  position integer not null,
  attribute_id text not null,
  value text not null,
  value_folded text not null,
  primary key (company_id, compatibility_id, position),
  foreign key (company_id, compatibility_id) references compatibilities (company_id, id) on delete cascade
);

-- RLS es la red, no el aislamiento: el adaptador además filtra por `company_id`. Sin
-- `app.company_id` la comparación da nulo y no pasa ninguna fila (falla cerrado). `force`
-- sujeta también al dueño de la tabla; un superusuario esquiva las políticas.
alter table compatibilities enable row level security;
alter table compatibilities force row level security;
create policy compatibilities_company on compatibilities
  using (company_id = current_company())
  with check (company_id = current_company());

alter table compatibility_targets enable row level security;
alter table compatibility_targets force row level security;
create policy compatibility_targets_company on compatibility_targets
  using (company_id = current_company())
  with check (company_id = current_company());
