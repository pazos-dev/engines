-- Artículos, sus valores y sus variantes (S7, S9 del adaptador).
--
-- Sin cascada en `category_id`: el artículo se lee con su categoría, así que la baja
-- que dejaría de poder reconstruirlo se rechaza (S5, S13). Las listas del agregado
-- cuelgan del artículo y se borran con él.
--
-- `company_id` es parte de la identidad y del aislamiento (S6): las claves primarias y
-- foráneas son compuestas y los únicos son por compañía. El id de la variante es único
-- por compañía, que es la garantía que el motor delega al almacén (S9).

create table articles (
  company_id text not null,
  id text not null,
  name text not null,
  name_folded text not null,
  category_id text not null,
  revision integer not null,
  primary key (company_id, id),
  foreign key (company_id, category_id) references categories (company_id, id)
);

create table article_values (
  company_id text not null,
  article_id text not null,
  position integer not null,
  attribute_id text not null,
  value text not null,
  primary key (company_id, article_id, position),
  foreign key (company_id, article_id) references articles (company_id, id) on delete cascade
);

create table article_variants (
  company_id text not null,
  id text not null,
  article_id text not null,
  position integer not null,
  name text not null,
  sku text not null,
  primary key (company_id, id),
  foreign key (company_id, article_id) references articles (company_id, id) on delete cascade,
  constraint article_variants_sku_key unique (company_id, sku),
  constraint article_variants_position_key unique (company_id, article_id, position)
);

-- `article_variants` no lleva índice por `article_id`: el único
-- `(company_id, article_id, position)` ya lo cubre como prefijo y otro igual sólo encarece la
-- escritura.
create table article_variant_values (
  company_id text not null,
  variant_id text not null,
  position integer not null,
  attribute_id text not null,
  value text not null,
  primary key (company_id, variant_id, position),
  foreign key (company_id, variant_id) references article_variants (company_id, id) on delete cascade
);

-- RLS es la red, no el aislamiento: el adaptador además filtra por `company_id`. Sin
-- `app.company_id` la comparación da nulo y no pasa ninguna fila (falla cerrado). `force`
-- sujeta también al dueño de la tabla; un superusuario esquiva las políticas.
alter table articles enable row level security;
alter table articles force row level security;
create policy articles_company on articles
  using (company_id = current_company())
  with check (company_id = current_company());

alter table article_values enable row level security;
alter table article_values force row level security;
create policy article_values_company on article_values
  using (company_id = current_company())
  with check (company_id = current_company());

alter table article_variants enable row level security;
alter table article_variants force row level security;
create policy article_variants_company on article_variants
  using (company_id = current_company())
  with check (company_id = current_company());

alter table article_variant_values enable row level security;
alter table article_variant_values force row level security;
create policy article_variant_values_company on article_variant_values
  using (company_id = current_company())
  with check (company_id = current_company());
