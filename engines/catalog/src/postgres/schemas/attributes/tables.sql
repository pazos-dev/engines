-- Atributos del catálogo: los que una categoría declara y los que un artículo
-- declara con un valor.
--
-- Nombres sin calificar a propósito: el DDL se aplica con el `search_path` puesto en
-- el esquema de este dominio, así que el mismo archivo sirve para cualquier catálogo
-- (S2, S6). Sin índice propio: la clave primaria es el único acceso y `saved_at` sólo
-- guarda el orden de alta. `company_id` es parte de la identidad y del aislamiento (S6).
--
-- `current_company()` se define acá porque `attributes` es el primer esquema que se
-- crea: los demás dominios la resuelven por `search_path` al crear sus políticas.

create or replace function current_company() returns text
  language sql
  stable
  as $$ select current_setting('app.company_id', true) $$;

create table attributes (
  company_id text not null,
  id text not null,
  name text not null,
  creates_variant boolean not null,
  saved_at bigserial not null,
  primary key (company_id, id)
);

-- RLS es la red, no el aislamiento: el adaptador además filtra por `company_id`. Sin
-- `app.company_id` la comparación da nulo y no pasa ninguna fila (falla cerrado). `force`
-- sujeta también al dueño de la tabla; un superusuario esquiva las políticas.
alter table attributes enable row level security;
alter table attributes force row level security;
create policy attributes_company on attributes
  using (company_id = current_company())
  with check (company_id = current_company());
