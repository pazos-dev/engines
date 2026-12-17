-- Servicios del catálogo, sus variantes, objetivos y repuestos sugeridos (S9 del adaptador).
--
-- `services.category_id` referencia `categories` sin cascada, como `articles.category_id`:
-- la baja de una categoría que un servicio usa se rechaza en vez de dejar un servicio que no
-- se puede reconstruir. Las listas del agregado cuelgan del servicio o de su variante y se
-- borran con él.
--
-- `company_id` es parte de la identidad y del aislamiento (S6): las claves primarias y
-- foráneas son compuestas y los únicos son por compañía. El id de la variante es único por
-- compañía, igual que `article_variants.id` (S4). `attribute_id`, `category_id` y
-- `article_id` de las listas hijas son texto validado por la aplicación al escribir, sin
-- clave foránea, igual que `compatibility_targets.attribute_id` y
-- `article_values.attribute_id`: la lista no se lee sola.
-- `value` guarda el valor crudo y `value_folded` el plegado con `comparableValue` al guardar.
--
-- `estimated_time_min` es opcional y entero positivo cuando se declara (S10); el de la variante
-- nulo hereda el del servicio. `revision` sube en cada `update` que exige la revisión esperada (S11).

create table services (
  company_id text not null,
  id text not null,
  name text not null,
  name_folded text not null,
  category_id text,
  estimated_time_min integer check (estimated_time_min is null or estimated_time_min > 0),
  revision integer not null,
  primary key (company_id, id),
  foreign key (company_id, category_id) references categories (company_id, id)
);

create table service_variants (
  company_id text not null,
  id text not null,
  service_id text not null,
  position integer not null,
  name text not null,
  estimated_time_min integer check (estimated_time_min is null or estimated_time_min > 0),
  primary key (company_id, id),
  foreign key (company_id, service_id) references services (company_id, id) on delete cascade,
  constraint service_variants_position_key unique (company_id, service_id, position)
);

create table service_variant_targets (
  company_id text not null,
  service_variant_id text not null,
  position integer not null,
  attribute_id text not null,
  value text not null,
  value_folded text not null,
  primary key (company_id, service_variant_id, position),
  foreign key (company_id, service_variant_id) references service_variants (company_id, id) on delete cascade
);

create table service_spare_categories (
  company_id text not null,
  service_id text not null,
  position integer not null,
  category_id text not null,
  primary key (company_id, service_id, position),
  foreign key (company_id, service_id) references services (company_id, id) on delete cascade
);

create table service_spare_parts (
  company_id text not null,
  service_id text not null,
  position integer not null,
  article_id text not null,
  primary key (company_id, service_id, position),
  foreign key (company_id, service_id) references services (company_id, id) on delete cascade
);

-- RLS es la red, no el aislamiento: el adaptador además filtra por `company_id`. Sin
-- `app.company_id` la comparación da nulo y no pasa ninguna fila (falla cerrado). `force`
-- sujeta también al dueño de la tabla; un superusuario esquiva las políticas.
alter table services enable row level security;
alter table services force row level security;
create policy services_company on services
  using (company_id = current_company())
  with check (company_id = current_company());

alter table service_variants enable row level security;
alter table service_variants force row level security;
create policy service_variants_company on service_variants
  using (company_id = current_company())
  with check (company_id = current_company());

alter table service_variant_targets enable row level security;
alter table service_variant_targets force row level security;
create policy service_variant_targets_company on service_variant_targets
  using (company_id = current_company())
  with check (company_id = current_company());

alter table service_spare_categories enable row level security;
alter table service_spare_categories force row level security;
create policy service_spare_categories_company on service_spare_categories
  using (company_id = current_company())
  with check (company_id = current_company());

alter table service_spare_parts enable row level security;
alter table service_spare_parts force row level security;
create policy service_spare_parts_company on service_spare_parts
  using (company_id = current_company())
  with check (company_id = current_company());
