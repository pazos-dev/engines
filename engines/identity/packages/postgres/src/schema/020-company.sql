-- 020 · Companía: la unidad de tenencia (D3, S2).
--
-- Es la raiz de las claves compuestas de D35: las tablas que cruzan un limite de inquilino apuntan
-- a `company(id)` por `company_id`. El plan no vive aca (D18) y el nombre es columna propia, no
-- parte del jsonb (D15).

create table company (
  id uuid primary key,
  name text not null,
  slug text not null,
  status text not null default 'active',
  settings identity_settings,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- `Company.name` llega recortado del agregado: el limite es el de la forma, no una decision de
  -- negocio. Un nombre con espacios en los extremos seria otro nombre en la base.
  constraint company_name_ck check (char_length(name) between 1 and 120 and name = btrim(name)),
  -- `Slug` deriva minusculas sin acentos y guiones simples; la base no acepta otra forma.
  constraint company_slug_ck check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 63),
  constraint company_status_ck check (status in ('active', 'suspended', 'archived')),
  -- La carrera del alta la decide este unico y no la pre-consulta del caso de uso (L24).
  constraint company_slug_uk unique (slug)
);

create trigger company_touch_updated_at
  before update on company
  for each row
  execute function identity_touch_updated_at();
