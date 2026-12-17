/**
 * DDL del catálogo por dominio, generado desde los `.sql` de `src/postgres/schemas`.
 *
 * No se edita a mano: `pnpm generate:sql` lo reescribe desde los archivos fuente, y
 * `test/postgres/generatedSql.test.ts` falla si quedó viejo.
 */

export const generatedScripts = {
  attributes: [
    `-- Atributos del catálogo: los que una categoría declara y los que un artículo
-- declara con un valor.
--
-- Nombres sin calificar a propósito: el DDL se aplica con el \`search_path\` puesto en
-- el esquema de este dominio, así que el mismo archivo sirve para cualquier catálogo
-- (S2, S6). Sin índice propio: la clave primaria es el único acceso y \`saved_at\` sólo
-- guarda el orden de alta. \`company_id\` es parte de la identidad y del aislamiento (S6).
--
-- \`current_company()\` se define acá porque \`attributes\` es el primer esquema que se
-- crea: los demás dominios la resuelven por \`search_path\` al crear sus políticas.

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

-- RLS es la red, no el aislamiento: el adaptador además filtra por \`company_id\`. Sin
-- \`app.company_id\` la comparación da nulo y no pasa ninguna fila (falla cerrado). \`force\`
-- sujeta también al dueño de la tabla; un superusuario esquiva las políticas.
alter table attributes enable row level security;
alter table attributes force row level security;
create policy attributes_company on attributes
  using (company_id = current_company())
  with check (company_id = current_company());
`,
  ],
  categories: [
    `-- Categorías y los atributos que cada una declara, en orden (S7 del adaptador).
--
-- \`category_attributes.attribute_id\` referencia el esquema \`attributes\` sin cascada:
-- la baja de un atributo que una categoría declara se rechaza en vez de dejar una
-- declaración huérfana. \`category_id\` sí cae con su categoría: la declaración no se
-- lee sola (S5, S13).
--
-- \`parent_id\` es el único padre de la categoría, nullable porque una raíz no tiene.
-- La referencia a la propia tabla tampoco tiene cascada: la baja de una categoría con
-- subcategorías se rechaza en vez de dejar el árbol partido (S10, S13). Al ser una FK
-- compuesta con la misma columna \`company_id\`, cruzar compañías es irrepresentable.
--
-- \`category_attributes\` guarda solo lo que la categoría declara: lo heredado se
-- resuelve al leer la cadena de \`parent_id\` (S2, S13).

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

-- RLS es la red, no el aislamiento: el adaptador además filtra por \`company_id\`. Sin
-- \`app.company_id\` la comparación da nulo y no pasa ninguna fila (falla cerrado). \`force\`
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
`,
    `-- La misma colación que el \`ORDER BY\` de la búsqueda, por la misma razón que en
-- \`articles_name_folded\`; \`company_id\` va adelante para acotar por la empresa del alcance.
create index categories_name_folded on categories (company_id, name_folded collate "C", id collate "C");

-- Sin este índice, filtrar por hijos directos, armar el subárbol y comprobar que una
-- categoría no tiene hijas recorren la tabla entera (S13).
create index categories_parent on categories (company_id, parent_id);

-- Sin este índice, comprobar la referencia al quitar un atributo recorre la
-- declaración de todas las categorías (S13).
create index category_attributes_attribute on category_attributes (company_id, attribute_id);
`,
  ],
  articles: [
    `-- Artículos, sus valores y sus variantes (S7, S9 del adaptador).
--
-- Sin cascada en \`category_id\`: el artículo se lee con su categoría, así que la baja
-- que dejaría de poder reconstruirlo se rechaza (S5, S13). Las listas del agregado
-- cuelgan del artículo y se borran con él.
--
-- \`company_id\` es parte de la identidad y del aislamiento (S6): las claves primarias y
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

-- \`article_variants\` no lleva índice por \`article_id\`: el único
-- \`(company_id, article_id, position)\` ya lo cubre como prefijo y otro igual sólo encarece la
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

-- RLS es la red, no el aislamiento: el adaptador además filtra por \`company_id\`. Sin
-- \`app.company_id\` la comparación da nulo y no pasa ninguna fila (falla cerrado). \`force\`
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
`,
    `-- El orden de búsqueda se apoya en el nombre plegado, con el id de desempate para que
-- las páginas sean estables (S8). Las dos columnas van con la colación del \`ORDER BY\`:
-- un índice con la colación de la base no ordena igual y el planificador termina
-- ordenando la tabla entera en cada página. \`company_id\` va adelante por el alcance.
create index articles_name_folded on articles (company_id, name_folded collate "C", id collate "C");

-- Sin este índice, comprobar la referencia al quitar una categoría recorre todos los
-- artículos (S13).
create index articles_category on articles (company_id, category_id);

-- La búsqueda por tokens entra como substring del nombre, y este índice trigram la
-- acelera: \`LIKE '%token%'\` se resuelve por los trigramas del patrón. Es sólo
-- velocidad —sin él las consultas siguen siendo correctas—, así que no lleva
-- condición de existencia: el esquema se rehace entero y el índice nace con él.
--
-- El opclass se nombra con el esquema **real** de la extensión, que se lee de
-- \`pg_extension.extnamespace\`, y no sin calificar: \`pg_trgm\` puede vivir en un esquema
-- que no esté en el \`search_path\` de la conexión —en esta máquina vive en otro— y el
-- \`create index\` fallaría con \`42704\` (S9).
do $$
declare
  extension_schema text;
begin
  select n.nspname
    into extension_schema
    from pg_extension e
    join pg_namespace n on n.oid = e.extnamespace
   where e.extname = 'pg_trgm';

  if extension_schema is null then
    raise exception 'falta la extensión pg_trgm: createSchema la instala antes del DDL';
  end if;

  execute format(
    'create index articles_name_folded_trgm on articles using gin (name_folded %I.gin_trgm_ops)',
    extension_schema
  );
end
$$;
`,
  ],
  compatibilities: [
    `-- Enunciados de compatibilidad declarados por un artículo (S11 del adaptador).
--
-- \`declared_at\` no es una fecha: es el orden de alta, el mismo que respeta el adaptador
-- en memoria al devolver los enunciados de un artículo. La firma es del hecho completo y
-- va en \`jsonb\`: comparar listas con \`text\` exige un separador, y cualquier separador
-- puede aparecer en un valor. Lo que se indexa es su resumen \`sha256\`, de tamaño fijo: el
-- \`jsonb\` entero no entra en el techo del btree y un objetivo largo nunca llegaría a
-- guardarse. La igualdad exacta la hace el adaptador, que compara la firma completa.
-- \`target_count\` es cuántos pares exige el enunciado, y el enunciado es inmutable: con
-- ese número la lectura por equipo cuenta en vez de recorrer.
--
-- \`company_id\` es parte de la identidad y del aislamiento (S6): la firma es única por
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

-- RLS es la red, no el aislamiento: el adaptador además filtra por \`company_id\`. Sin
-- \`app.company_id\` la comparación da nulo y no pasa ninguna fila (falla cerrado). \`force\`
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
`,
    `create index compatibilities_article on compatibilities (company_id, article_id, declared_at);

-- El objetivo vacío cubre cualquier equipo: se encuentra sin tocar los pares.
create index compatibilities_empty_target on compatibilities (company_id, id collate "C") where target_count = 0;

-- El equipo se busca por par, no recorriendo los enunciados del catálogo.
create index compatibility_targets_pair on compatibility_targets (company_id, attribute_id, value_folded);
`,
  ],
  services: [
    `-- Servicios del catálogo, sus variantes, objetivos y repuestos sugeridos (S9 del adaptador).
--
-- \`services.category_id\` referencia \`categories\` sin cascada, como \`articles.category_id\`:
-- la baja de una categoría que un servicio usa se rechaza en vez de dejar un servicio que no
-- se puede reconstruir. Las listas del agregado cuelgan del servicio o de su variante y se
-- borran con él.
--
-- \`company_id\` es parte de la identidad y del aislamiento (S6): las claves primarias y
-- foráneas son compuestas y los únicos son por compañía. El id de la variante es único por
-- compañía, igual que \`article_variants.id\` (S4). \`attribute_id\`, \`category_id\` y
-- \`article_id\` de las listas hijas son texto validado por la aplicación al escribir, sin
-- clave foránea, igual que \`compatibility_targets.attribute_id\` y
-- \`article_values.attribute_id\`: la lista no se lee sola.
-- \`value\` guarda el valor crudo y \`value_folded\` el plegado con \`comparableValue\` al guardar.
--
-- \`estimated_time_min\` es opcional y entero positivo cuando se declara (S10); el de la variante
-- nulo hereda el del servicio. \`revision\` sube en cada \`update\` que exige la revisión esperada (S11).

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

-- RLS es la red, no el aislamiento: el adaptador además filtra por \`company_id\`. Sin
-- \`app.company_id\` la comparación da nulo y no pasa ninguna fila (falla cerrado). \`force\`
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
`,
    `-- El orden de búsqueda se apoya en el nombre plegado, con el id de desempate para que las
-- páginas sean estables (S7). Las dos columnas van con la colación del \`ORDER BY\`: un índice
-- con la colación de la base no ordena igual y el planificador termina ordenando la tabla
-- entera en cada página. \`company_id\` va adelante por el alcance.
create index services_name_folded on services (company_id, name_folded collate "C", id collate "C");

-- Sin este índice, comprobar la referencia al quitar una categoría recorre todos los
-- servicios (S3).
create index services_category on services (company_id, category_id);

-- Las claves foráneas hijas ya quedan cubiertas como prefijo de las claves primarias y del
-- único \`(company_id, service_variant_id, position)\`, \`(company_id, service_id, position)\` y
-- \`(company_id, service_id, position)\`, así que no se agregan índices redundantes.
`,
  ],
} as const;
