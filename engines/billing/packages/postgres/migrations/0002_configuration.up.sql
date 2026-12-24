-- 0002 · Configuracion tributaria y politica de redondeo por empresa, con RLS forzada.
--
-- tax_definitions guarda versiones inmutables por codigo con vigencia [valid_from, valid_until);
-- rounding_policies configura modo y momento por tipo de documento. El rol de aplicacion recibe
-- los grants del host (docs/multiempresa.md), igual que en 0001.

create table billing.tax_definitions (
  company_id text not null,
  id text not null,
  code text not null,
  name text not null,
  rate numeric not null,
  purchase_treatment text not null,
  valid_from timestamptz not null,
  valid_until timestamptz,
  version integer not null,
  created_at timestamptz not null default now(),
  primary key (company_id, id),
  constraint tax_definitions_code_version_key unique (company_id, code, version),
  constraint tax_definitions_rate_non_negative check (rate >= 0),
  constraint tax_definitions_rate_scale_check check (scale(rate) <= 12),
  constraint tax_definitions_purchase_treatment_check check (purchase_treatment in ('credit', 'cost')),
  constraint tax_definitions_validity_check check (valid_until is null or valid_until > valid_from),
  constraint tax_definitions_version_positive check (version >= 1),
  constraint tax_definitions_text_check check (
    length(btrim(id)) > 0 and length(btrim(code)) > 0 and length(btrim(name)) > 0
  )
);

create table billing.rounding_policies (
  company_id text not null,
  document_type text not null,
  rounding_mode text not null,
  tax_timing text not null,
  updated_at timestamptz not null default now(),
  primary key (company_id, document_type),
  constraint rounding_policies_mode_check check (rounding_mode in ('HALF_UP', 'HALF_EVEN', 'DOWN')),
  constraint rounding_policies_timing_check check (tax_timing in ('per-line', 'per-tax')),
  constraint rounding_policies_document_type_check check (length(btrim(document_type)) > 0)
);

alter table billing.tax_definitions enable row level security;
alter table billing.tax_definitions force row level security;

create policy tenant_isolation on billing.tax_definitions
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.rounding_policies enable row level security;
alter table billing.rounding_policies force row level security;

create policy tenant_isolation on billing.rounding_policies
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
