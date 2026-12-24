-- 0003 · Presupuestos, historial de revisiones, ventas y lineas comerciales con RLS forzada.
--
-- quotes guarda la propuesta vigente y su snapshot calculado; quote_lines las lineas normalizadas;
-- quote_revisions archiva snapshots inmutables de revisiones anteriores. sales conserva la venta
-- independiente o convertida desde un presupuesto aceptado (unique parcial por company/quote) y
-- sale_lines sus lineas propias. Todas las tablas llevan company_id, PK/unique/FK compuestas y RLS
-- ENABLE + FORCE con using/with check sobre app.company_id.

create table billing.quotes (
  company_id text not null,
  id text not null,
  direction text not null,
  status text not null,
  revision integer not null,
  party_id text not null,
  counterparty jsonb not null,
  currency_code text not null,
  currency_scale integer not null,
  prices_include_taxes boolean not null,
  valid_until timestamptz,
  rounding_mode text not null,
  tax_timing text not null,
  global_discount jsonb,
  calculation jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, id),
  constraint quotes_direction_check check (direction in ('sale', 'purchase')),
  constraint quotes_status_check check (
    status in ('draft', 'sent', 'accepted', 'rejected', 'expired', 'cancelled')
  ),
  constraint quotes_revision_positive check (revision >= 1),
  constraint quotes_rounding_mode_check check (rounding_mode in ('HALF_UP', 'HALF_EVEN', 'DOWN')),
  constraint quotes_tax_timing_check check (tax_timing in ('per-line', 'per-tax')),
  constraint quotes_currency_scale_check check (currency_scale >= 0),
  constraint quotes_text_check check (
    length(btrim(id)) > 0
    and length(btrim(party_id)) > 0
    and length(btrim(currency_code)) > 0
  ),
  constraint quotes_counterparty_check check (jsonb_typeof(counterparty) = 'object'),
  constraint quotes_calculation_check check (jsonb_typeof(calculation) = 'object')
);

create index quotes_list_idx on billing.quotes (company_id, id);

create table billing.quote_lines (
  company_id text not null,
  quote_id text not null,
  line_id text not null,
  position integer not null,
  kind text not null,
  quantity numeric not null,
  line_data jsonb not null,
  primary key (company_id, quote_id, line_id),
  constraint quote_lines_position_unique unique (company_id, quote_id, position),
  constraint quote_lines_quote_fk foreign key (company_id, quote_id)
    references billing.quotes (company_id, id),
  constraint quote_lines_position_non_negative check (position >= 0),
  constraint quote_lines_kind_check check (
    kind in ('product', 'service', 'manual-service', 'charge')
  ),
  constraint quote_lines_quantity_positive check (quantity > 0),
  constraint quote_lines_quantity_scale_check check (scale(quantity) <= 12),
  constraint quote_lines_text_check check (length(btrim(line_id)) > 0),
  constraint quote_lines_data_check check (jsonb_typeof(line_data) = 'object')
);

create table billing.quote_revisions (
  company_id text not null,
  quote_id text not null,
  revision integer not null,
  status text not null,
  snapshot jsonb not null,
  archived_at timestamptz not null default now(),
  primary key (company_id, quote_id, revision),
  constraint quote_revisions_quote_fk foreign key (company_id, quote_id)
    references billing.quotes (company_id, id),
  constraint quote_revisions_revision_positive check (revision >= 1),
  constraint quote_revisions_status_check check (
    status in ('draft', 'sent', 'accepted', 'rejected', 'expired', 'cancelled')
  ),
  constraint quote_revisions_snapshot_check check (jsonb_typeof(snapshot) = 'object')
);

create table billing.sales (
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
  calculation jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, id),
  constraint sales_quote_fk foreign key (company_id, quote_id)
    references billing.quotes (company_id, id),
  constraint sales_status_check check (
    status in ('draft', 'confirmed', 'closed', 'cancelled')
  ),
  constraint sales_revision_positive check (revision >= 1),
  constraint sales_rounding_mode_check check (rounding_mode in ('HALF_UP', 'HALF_EVEN', 'DOWN')),
  constraint sales_tax_timing_check check (tax_timing in ('per-line', 'per-tax')),
  constraint sales_currency_scale_check check (currency_scale >= 0),
  constraint sales_text_check check (
    length(btrim(id)) > 0
    and length(btrim(party_id)) > 0
    and length(btrim(currency_code)) > 0
  ),
  constraint sales_counterparty_check check (jsonb_typeof(counterparty) = 'object'),
  constraint sales_calculation_check check (jsonb_typeof(calculation) = 'object')
);

create unique index sales_quote_unique
  on billing.sales (company_id, quote_id) where quote_id is not null;
create index sales_list_idx on billing.sales (company_id, id);

create table billing.sale_lines (
  company_id text not null,
  sale_id text not null,
  line_id text not null,
  position integer not null,
  kind text not null,
  quantity numeric not null,
  line_data jsonb not null,
  primary key (company_id, sale_id, line_id),
  constraint sale_lines_position_unique unique (company_id, sale_id, position),
  constraint sale_lines_sale_fk foreign key (company_id, sale_id)
    references billing.sales (company_id, id),
  constraint sale_lines_position_non_negative check (position >= 0),
  constraint sale_lines_kind_check check (
    kind in ('product', 'service', 'manual-service', 'charge')
  ),
  constraint sale_lines_quantity_positive check (quantity > 0),
  constraint sale_lines_quantity_scale_check check (scale(quantity) <= 12),
  constraint sale_lines_text_check check (length(btrim(line_id)) > 0),
  constraint sale_lines_data_check check (jsonb_typeof(line_data) = 'object')
);

alter table billing.quotes enable row level security;
alter table billing.quotes force row level security;

create policy tenant_isolation on billing.quotes
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.quote_lines enable row level security;
alter table billing.quote_lines force row level security;

create policy tenant_isolation on billing.quote_lines
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.quote_revisions enable row level security;
alter table billing.quote_revisions force row level security;

create policy tenant_isolation on billing.quote_revisions
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.sales enable row level security;
alter table billing.sales force row level security;

create policy tenant_isolation on billing.sales
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.sale_lines enable row level security;
alter table billing.sale_lines force row level security;

create policy tenant_isolation on billing.sale_lines
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
