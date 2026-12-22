-- 0004 · Compras independientes con lineas, componentes de costo y RLS forzada.
--
-- purchases conserva la compra directa o convertida desde un presupuesto aceptado (unique parcial
-- por company/quote), sus snapshots congelados de calculo/costo y cost_components en JSONB.
-- purchase_lines guarda las lineas normalizadas (incluido chargeKind cuando el cargo ya es linea).
-- Todas las tablas llevan company_id, PK/unique/FK compuestas y RLS ENABLE + FORCE.

create table billing.purchases (
  company_id text not null,
  id text not null,
  quote_id text,
  status text not null,
  revision integer not null,
  party_id text not null,
  counterparty jsonb not null,
  currency_code text not null,
  currency_scale integer not null,
  prices_include_taxes boolean not null,
  rounding_mode text not null,
  tax_timing text not null,
  global_discount jsonb,
  cost_components jsonb not null,
  calculation jsonb not null,
  cost_breakdown jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, id),
  constraint purchases_quote_fk foreign key (company_id, quote_id)
    references billing.quotes (company_id, id),
  constraint purchases_status_check check (
    status in ('draft', 'confirmed', 'closed', 'cancelled')
  ),
  constraint purchases_revision_positive check (revision >= 1),
  constraint purchases_rounding_mode_check check (rounding_mode in ('HALF_UP', 'HALF_EVEN', 'DOWN')),
  constraint purchases_tax_timing_check check (tax_timing in ('per-line', 'per-tax')),
  constraint purchases_currency_scale_check check (currency_scale >= 0),
  constraint purchases_text_check check (
    length(btrim(id)) > 0
    and length(btrim(party_id)) > 0
    and length(btrim(currency_code)) > 0
  ),
  constraint purchases_counterparty_check check (jsonb_typeof(counterparty) = 'object'),
  constraint purchases_cost_components_check check (jsonb_typeof(cost_components) = 'array'),
  constraint purchases_calculation_check check (jsonb_typeof(calculation) = 'object'),
  constraint purchases_cost_breakdown_check check (jsonb_typeof(cost_breakdown) = 'object')
);

create unique index purchases_quote_unique
  on billing.purchases (company_id, quote_id) where quote_id is not null;
create index purchases_list_idx on billing.purchases (company_id, id);

create table billing.purchase_lines (
  company_id text not null,
  purchase_id text not null,
  line_id text not null,
  position integer not null,
  kind text not null,
  quantity numeric not null,
  line_data jsonb not null,
  primary key (company_id, purchase_id, line_id),
  constraint purchase_lines_position_unique unique (company_id, purchase_id, position),
  constraint purchase_lines_purchase_fk foreign key (company_id, purchase_id)
    references billing.purchases (company_id, id),
  constraint purchase_lines_position_non_negative check (position >= 0),
  constraint purchase_lines_kind_check check (
    kind in ('product', 'service', 'manual-service', 'charge')
  ),
  constraint purchase_lines_quantity_positive check (quantity > 0),
  constraint purchase_lines_quantity_scale_check check (scale(quantity) <= 12),
  constraint purchase_lines_text_check check (length(btrim(line_id)) > 0),
  constraint purchase_lines_data_check check (jsonb_typeof(line_data) = 'object')
);

alter table billing.purchases enable row level security;
alter table billing.purchases force row level security;

create policy tenant_isolation on billing.purchases
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.purchase_lines enable row level security;
alter table billing.purchase_lines force row level security;

create policy tenant_isolation on billing.purchase_lines
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
