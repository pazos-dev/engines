-- 0001 · Esquema party: terceros por empresa con unicidad fiscal y RLS forzada.
--
-- La identificacion fiscal es unica por empresa (incluye tipo y valor normalizado) y la politica
-- aisla cada fila por `app.company_id`, que el adaptador fija por transaccion (docs/multiempresa.md).
create table party.party (
  company_id text not null,
  id text not null,
  kind text not null check (kind in ('person', 'company')),
  name text not null,
  tax_id_type text not null check (tax_id_type in ('RUT', 'CI')),
  tax_id_value text not null,
  addresses jsonb not null,
  tax_condition text,
  contact_email text,
  contact_phone text,
  roles jsonb not null,
  default_price_list_id text,
  active boolean not null default true,
  revision integer not null default 1 check (revision >= 1),
  primary key (company_id, id),
  constraint party_tax_id_unique unique (company_id, tax_id_type, tax_id_value)
);

-- El indice cubre igualdad y prefijos por nombre; la busqueda por subcadena usa strpos y no lo
-- aprovecha: evaluar pg_trgm cuando el volumen de terceros lo justifique.
create index party_name_search on party.party (company_id, lower(name));

alter table party.party enable row level security;
alter table party.party force row level security;

create policy tenant_isolation on party.party
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
