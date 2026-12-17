-- Categorías y los atributos que cada una declara, en orden (S7 del adaptador).
--
-- `category_attributes.attribute_id` referencia el esquema `attributes` sin cascada:
-- la baja de un atributo que una categoría declara se rechaza en vez de dejar una
-- declaración huérfana. `category_id` sí cae con su categoría: la declaración no se
-- lee sola (S5, S13).
--
-- `parent_id` es el único padre de la categoría, nullable porque una raíz no tiene.
-- La referencia a la propia tabla tampoco tiene cascada: la baja de una categoría con
-- subcategorías se rechaza en vez de dejar el árbol partido (S10, S13). Al ser una FK
-- compuesta con la misma columna `company_id`, cruzar compañías es irrepresentable.
--
-- `category_attributes` guarda solo lo que la categoría declara: lo heredado se
-- resuelve al leer la cadena de `parent_id` (S2, S13).

create table categories (
  company_id text not null,
  id text not null,
  name text not null,
  name_folded text not null,
  parent_id text,
  primary key (company_id, id),
  constraint categories_parent_id_fkey foreign key (company_id, parent_id)
    references categories (company_id, id)
);

create table category_attributes (
  company_id text not null,
  category_id text not null,
  position integer not null,
  attribute_id text not null,
  primary key (company_id, category_id, position),
  foreign key (company_id, category_id) references categories (company_id, id) on delete cascade,
  foreign key (company_id, attribute_id) references attributes (company_id, id)
);

-- RLS es la red, no el aislamiento: el adaptador además filtra por `company_id`. Sin
-- `app.company_id` la comparación da nulo y no pasa ninguna fila (falla cerrado). `force`
-- sujeta también al dueño de la tabla; un superusuario esquiva las políticas.
alter table categories enable row level security;
alter table categories force row level security;
create policy categories_company on categories
  using (company_id = current_company())
  with check (company_id = current_company());

alter table category_attributes enable row level security;
alter table category_attributes force row level security;
create policy category_attributes_company on category_attributes
  using (company_id = current_company())
  with check (company_id = current_company());
