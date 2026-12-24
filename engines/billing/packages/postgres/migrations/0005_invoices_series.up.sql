-- 0005 · Series documentales, borradores de factura, fuentes N:M y consumo acumulado.
--
-- document_series guarda series por empresa/tipo con rango y contador local nullable (solo
-- internal). invoices conserva borradores con revision optimista, snapshot opaco del emisor,
-- referencia opcional a serie y comprobante de proveedor unico por empresa/tercero/tipo/serie/
-- numero. invoice_lines y invoice_line_sources registran lineas y sus imputaciones N:M; el
-- consumo acumulado por linea de origen vive en source_line_usage con locks deterministas.
-- Todas las tablas llevan company_id, PK/FK compuestas, checks y RLS ENABLE + FORCE.

create table billing.document_series (
  company_id text not null,
  id text not null,
  document_type text not null,
  series_code text not null,
  numbering text not null,
  range_from integer not null,
  range_to integer not null,
  next_number integer,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, id),
  constraint document_series_code_unique unique (company_id, document_type, series_code),
  constraint document_series_type_check check (
    document_type in ('sale-invoice', 'sale-credit-note', 'sale-debit-note', 'purchase-invoice')
  ),
  constraint document_series_numbering_check check (numbering in ('internal', 'external')),
  constraint document_series_range_check check (
    range_from >= 1 and range_to >= range_from and range_to <= 999999999
  ),
  constraint document_series_counter_check check (
    (numbering = 'external' and next_number is null)
    or (
      numbering = 'internal'
      and next_number is not null
      and next_number >= range_from
      and next_number <= range_to + 1
    )
  ),
  constraint document_series_text_check check (
    length(btrim(id)) > 0 and length(btrim(series_code)) > 0
  )
);

create index document_series_list_idx on billing.document_series (company_id, id);

create table billing.invoices (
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
  issuer_snapshot jsonb not null,
  series_id text,
  supplier_voucher jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, id),
  constraint invoices_series_fk foreign key (company_id, series_id)
    references billing.document_series (company_id, id),
  constraint invoices_direction_check check (direction in ('sale', 'purchase')),
  constraint invoices_status_check check (status in ('draft')),
  constraint invoices_revision_positive check (revision >= 1),
  constraint invoices_currency_scale_check check (currency_scale >= 0),
  constraint invoices_text_check check (
    length(btrim(id)) > 0
    and length(btrim(party_id)) > 0
    and length(btrim(currency_code)) > 0
  ),
  constraint invoices_counterparty_check check (jsonb_typeof(counterparty) = 'object'),
  constraint invoices_issuer_check check (jsonb_typeof(issuer_snapshot) = 'object'),
  constraint invoices_supplier_voucher_check check (
    supplier_voucher is null
    or (
      direction = 'purchase'
      and jsonb_typeof(supplier_voucher) = 'object'
      and length(btrim(coalesce(supplier_voucher ->> 'typeCode', ''))) > 0
      and length(btrim(coalesce(supplier_voucher ->> 'series', ''))) > 0
      and length(btrim(coalesce(supplier_voucher ->> 'number', ''))) > 0
    )
  ),
  constraint invoices_voucher_direction_check check (
    (direction = 'purchase' and supplier_voucher is not null)
    or (direction = 'sale' and supplier_voucher is null)
  )
);

create unique index invoices_supplier_voucher_unique
  on billing.invoices (
    company_id,
    party_id,
    (supplier_voucher ->> 'typeCode'),
    (supplier_voucher ->> 'series'),
    (supplier_voucher ->> 'number')
  )
  where supplier_voucher is not null;

create index invoices_list_idx on billing.invoices (company_id, id);

create table billing.invoice_lines (
  company_id text not null,
  invoice_id text not null,
  line_id text not null,
  position integer not null,
  kind text not null,
  quantity numeric not null,
  line_data jsonb not null,
  primary key (company_id, invoice_id, line_id),
  constraint invoice_lines_position_unique unique (company_id, invoice_id, position),
  constraint invoice_lines_invoice_fk foreign key (company_id, invoice_id)
    references billing.invoices (company_id, id),
  constraint invoice_lines_position_non_negative check (position >= 0),
  constraint invoice_lines_kind_check check (
    kind in ('product', 'service', 'manual-service', 'charge')
  ),
  constraint invoice_lines_quantity_positive check (quantity > 0),
  constraint invoice_lines_quantity_scale_check check (scale(quantity) <= 12),
  constraint invoice_lines_text_check check (length(btrim(line_id)) > 0),
  constraint invoice_lines_data_check check (jsonb_typeof(line_data) = 'object')
);

create table billing.invoice_line_sources (
  company_id text not null,
  invoice_id text not null,
  invoice_line_id text not null,
  source_type text not null,
  source_id text not null,
  source_line_id text not null,
  quantity numeric not null,
  allocation jsonb not null,
  primary key (
    company_id,
    invoice_id,
    invoice_line_id,
    source_type,
    source_id,
    source_line_id
  ),
  constraint invoice_line_sources_line_fk foreign key (company_id, invoice_id, invoice_line_id)
    references billing.invoice_lines (company_id, invoice_id, line_id),
  constraint invoice_line_sources_type_check check (source_type in ('sale', 'purchase')),
  constraint invoice_line_sources_quantity_positive check (quantity > 0),
  constraint invoice_line_sources_quantity_scale_check check (scale(quantity) <= 12),
  constraint invoice_line_sources_text_check check (
    length(btrim(invoice_line_id)) > 0
    and length(btrim(source_id)) > 0
    and length(btrim(source_line_id)) > 0
  ),
  constraint invoice_line_sources_allocation_check check (jsonb_typeof(allocation) = 'object')
);

create table billing.source_line_usage (
  company_id text not null,
  source_type text not null,
  source_id text not null,
  source_line_id text not null,
  currency_code text not null,
  currency_scale integer not null,
  quantity numeric not null,
  line_discount_minor bigint not null,
  global_discount_minor bigint not null,
  net_minor bigint not null,
  tax_usage jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (company_id, source_type, source_id, source_line_id),
  constraint source_line_usage_type_check check (source_type in ('sale', 'purchase')),
  constraint source_line_usage_quantity_non_negative check (quantity >= 0),
  constraint source_line_usage_quantity_scale_check check (scale(quantity) <= 12),
  constraint source_line_usage_minor_non_negative check (
    line_discount_minor >= 0 and global_discount_minor >= 0 and net_minor >= 0
  ),
  constraint source_line_usage_currency_scale_check check (currency_scale >= 0),
  constraint source_line_usage_text_check check (
    length(btrim(source_id)) > 0
    and length(btrim(source_line_id)) > 0
    and length(btrim(currency_code)) > 0
  ),
  constraint source_line_usage_tax_usage_check check (jsonb_typeof(tax_usage) = 'array')
);

alter table billing.document_series enable row level security;
alter table billing.document_series force row level security;

create policy tenant_isolation on billing.document_series
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.invoices enable row level security;
alter table billing.invoices force row level security;

create policy tenant_isolation on billing.invoices
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.invoice_lines enable row level security;
alter table billing.invoice_lines force row level security;

create policy tenant_isolation on billing.invoice_lines
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.invoice_line_sources enable row level security;
alter table billing.invoice_line_sources force row level security;

create policy tenant_isolation on billing.invoice_line_sources
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.source_line_usage enable row level security;
alter table billing.source_line_usage force row level security;

create policy tenant_isolation on billing.source_line_usage
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
