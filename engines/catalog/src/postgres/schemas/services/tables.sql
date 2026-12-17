-- Servicios del catálogo, sus variantes, objetivos y repuestos sugeridos (S9 del adaptador).
--
-- `services.category_id` referencia `categories` sin cascada, como `articles.category_id`:
-- la baja de una categoría que un servicio usa se rechaza en vez de dejar un servicio que no
-- se puede reconstruir. Las listas del agregado cuelgan del servicio o de su variante y se
-- borran con él.
--
-- El id de la variante es clave primaria por sí mismo: único en todo el catálogo, igual que
-- `article_variants.id` (S4). `attribute_id`, `category_id` y `article_id` de las listas hijas
-- son texto validado por la aplicación al escribir, sin clave foránea, igual que
-- `compatibility_targets.attribute_id` y `article_values.attribute_id`: la lista no se lee sola.
-- `value` guarda el valor crudo y `value_folded` el plegado con `comparableValue` al guardar.
--
-- `estimated_time_min` es opcional y entero positivo cuando se declara (S10); el de la variante
-- nulo hereda el del servicio. `revision` sube en cada `update` que exige la revisión esperada (S11).

create table services (
  id text primary key,
  name text not null,
  name_folded text not null,
  category_id text references categories (id),
  estimated_time_min integer check (estimated_time_min is null or estimated_time_min > 0),
  revision integer not null
);

create table service_variants (
  id text primary key,
  service_id text not null references services (id) on delete cascade,
  position integer not null,
  name text not null,
  estimated_time_min integer check (estimated_time_min is null or estimated_time_min > 0),
  constraint service_variants_position_key unique (service_id, position)
);

create table service_variant_targets (
  service_variant_id text not null references service_variants (id) on delete cascade,
  position integer not null,
  attribute_id text not null,
  value text not null,
  value_folded text not null,
  primary key (service_variant_id, position)
);

create table service_spare_categories (
  service_id text not null references services (id) on delete cascade,
  position integer not null,
  category_id text not null,
  primary key (service_id, position)
);

create table service_spare_parts (
  service_id text not null references services (id) on delete cascade,
  position integer not null,
  article_id text not null,
  primary key (service_id, position)
);
