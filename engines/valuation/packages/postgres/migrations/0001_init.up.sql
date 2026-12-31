-- 0001 · Esquema valuation: configuracion, estados, capas, entradas, costo de ventas y ajustes.
--
-- Toda tabla de negocio lleva company_id, claves/unicos/FK compuestas por empresa y checks para
-- cantidades, saldos y metodos. Importes en unidades menores BIGINT con codigo/escala de moneda;
-- decimales exactos como texto canonico; instantes TIMESTAMPTZ. RLS forzada por app.company_id.
create schema if not exists valuation;

create table valuation.method_configs (
  company_id text not null,
  id text not null,
  method text not null,
  warehouse_id text,
  recorded_at timestamptz not null,
  sequence bigint generated always as identity,
  primary key (company_id, id),
  constraint method_configs_method_check check (method in ('weighted-average', 'fifo')),
  constraint method_configs_text_check check (btrim(company_id) <> '' and btrim(id) <> ''),
  constraint method_configs_warehouse_check check (warehouse_id is null or btrim(warehouse_id) <> '')
);

create index method_configs_order_idx
  on valuation.method_configs (company_id, recorded_at desc, sequence desc);

create table valuation.settings (
  company_id text primary key,
  functional_currency_code text not null,
  functional_currency_scale smallint not null,
  updated_at timestamptz not null default now(),
  constraint settings_company_check check (btrim(company_id) <> ''),
  constraint settings_currency_check check (
    functional_currency_code ~ '^[A-Z]{3}$' and functional_currency_scale between 0 and 6
  )
);

create table valuation.weighted_average_states (
  company_id text not null,
  article_id text not null,
  warehouse_id text not null,
  quantity text not null,
  total_cost_minor_units bigint not null,
  currency_code text not null,
  currency_scale smallint not null,
  primary key (company_id, article_id, warehouse_id),
  constraint weighted_average_states_text_check check (
    btrim(company_id) <> '' and btrim(article_id) <> '' and btrim(warehouse_id) <> ''
  ),
  constraint weighted_average_states_quantity_check check (
    quantity ~ '^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$' and quantity::numeric >= 0
  ),
  constraint weighted_average_states_cost_check check (total_cost_minor_units >= 0),
  constraint weighted_average_states_balance_check check (
    quantity::numeric > 0 or total_cost_minor_units = 0
  ),
  constraint weighted_average_states_currency_check check (
    currency_code ~ '^[A-Z]{3}$' and currency_scale between 0 and 6
  )
);

create table valuation.cost_entries (
  company_id text not null,
  id text not null,
  article_id text not null,
  warehouse_id text not null,
  source_kind text not null,
  source_reference_id text not null,
  quantity text not null,
  document_minor_units bigint not null,
  document_currency_code text not null,
  document_currency_scale smallint not null,
  exchange_rate_from_code text,
  exchange_rate_from_scale smallint,
  exchange_rate_to_code text,
  exchange_rate_to_scale smallint,
  exchange_rate_factor text,
  functional_minor_units bigint not null,
  functional_currency_code text not null,
  functional_currency_scale smallint not null,
  unit_cost text not null,
  occurred_at timestamptz not null,
  recorded_at timestamptz not null,
  primary key (company_id, id),
  constraint cost_entries_scope_identity_key unique (company_id, id, article_id, warehouse_id),
  constraint cost_entries_source_key unique (company_id, source_kind, source_reference_id),
  constraint cost_entries_source_kind_check check (source_kind in ('purchase', 'movement', 'manual')),
  constraint cost_entries_text_check check (
    btrim(company_id) <> '' and btrim(id) <> '' and btrim(article_id) <> ''
    and btrim(warehouse_id) <> '' and btrim(source_reference_id) <> ''
  ),
  constraint cost_entries_quantity_check check (
    quantity ~ '^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$' and quantity::numeric > 0
  ),
  constraint cost_entries_document_money_check check (
    document_minor_units >= 0 and document_currency_code ~ '^[A-Z]{3}$'
    and document_currency_scale between 0 and 6
  ),
  constraint cost_entries_functional_money_check check (
    functional_minor_units >= 0 and functional_currency_code ~ '^[A-Z]{3}$'
    and functional_currency_scale between 0 and 6
  ),
  constraint cost_entries_unit_cost_check check (
    unit_cost ~ '^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$' and unit_cost::numeric >= 0
  ),
  constraint cost_entries_exchange_rate_check check (
    (
      exchange_rate_factor is null
      and exchange_rate_from_code is null and exchange_rate_from_scale is null
      and exchange_rate_to_code is null and exchange_rate_to_scale is null
    ) or (
      exchange_rate_factor is not null
      and exchange_rate_from_code ~ '^[A-Z]{3}$' and exchange_rate_from_scale between 0 and 6
      and exchange_rate_to_code ~ '^[A-Z]{3}$' and exchange_rate_to_scale between 0 and 6
      and exchange_rate_factor ~ '^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$'
      and exchange_rate_factor::numeric > 0
    )
  )
);

create index cost_entries_movement_idx
  on valuation.cost_entries (company_id, article_id, warehouse_id, occurred_at);

create table valuation.cost_layers (
  company_id text not null,
  id text not null,
  entry_id text not null,
  article_id text not null,
  warehouse_id text not null,
  source_kind text not null,
  source_reference_id text not null,
  quantity text not null,
  remaining_quantity text not null,
  remaining_cost_minor_units bigint not null,
  currency_code text not null,
  currency_scale smallint not null,
  sequence integer not null,
  occurred_at timestamptz not null,
  recorded_at timestamptz not null,
  primary key (company_id, id),
  constraint cost_layers_entry_key unique (company_id, entry_id),
  constraint cost_layers_entry_fk foreign key (company_id, entry_id, article_id, warehouse_id)
    references valuation.cost_entries (company_id, id, article_id, warehouse_id),
  constraint cost_layers_source_kind_check check (
    source_kind in ('purchase', 'movement', 'manual')
  ),
  constraint cost_layers_text_check check (
    btrim(company_id) <> '' and btrim(id) <> '' and btrim(entry_id) <> ''
    and btrim(article_id) <> '' and btrim(warehouse_id) <> ''
    and btrim(source_reference_id) <> ''
  ),
  constraint cost_layers_quantity_check check (
    quantity ~ '^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$' and quantity::numeric > 0
  ),
  constraint cost_layers_remaining_quantity_check check (
    remaining_quantity ~ '^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$'
    and remaining_quantity::numeric >= 0
    and remaining_quantity::numeric <= quantity::numeric
  ),
  constraint cost_layers_remaining_cost_check check (remaining_cost_minor_units >= 0),
  constraint cost_layers_balance_check check (
    remaining_quantity::numeric > 0 or remaining_cost_minor_units = 0
  ),
  constraint cost_layers_currency_check check (
    currency_code ~ '^[A-Z]{3}$' and currency_scale between 0 and 6
  ),
  constraint cost_layers_sequence_check check (sequence >= 0)
);

create index cost_layers_state_idx
  on valuation.cost_layers (company_id, article_id, warehouse_id, sequence asc, id collate "C" asc);

create table valuation.cost_of_sale_records (
  company_id text not null,
  id text not null,
  article_id text not null,
  warehouse_id text not null,
  source_kind text not null,
  source_reference_id text not null,
  quantity text not null,
  cost_minor_units bigint not null,
  currency_code text not null,
  currency_scale smallint not null,
  method text not null,
  occurred_at timestamptz not null,
  recorded_at timestamptz not null,
  primary key (company_id, id),
  constraint cost_of_sale_records_source_key unique (company_id, source_kind, source_reference_id),
  constraint cost_of_sale_records_source_kind_check check (
    source_kind in ('purchase', 'movement', 'manual')
  ),
  constraint cost_of_sale_records_method_check check (method in ('weighted-average', 'fifo')),
  constraint cost_of_sale_records_text_check check (
    btrim(company_id) <> '' and btrim(id) <> '' and btrim(article_id) <> ''
    and btrim(warehouse_id) <> '' and btrim(source_reference_id) <> ''
  ),
  constraint cost_of_sale_records_quantity_check check (
    quantity ~ '^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$' and quantity::numeric > 0
  ),
  constraint cost_of_sale_records_cost_check check (
    cost_minor_units >= 0 and currency_code ~ '^[A-Z]{3}$' and currency_scale between 0 and 6
  )
);

create index cost_of_sale_records_period_idx
  on valuation.cost_of_sale_records (company_id, occurred_at asc, id collate "C" asc);
create index cost_of_sale_records_movement_idx
  on valuation.cost_of_sale_records (company_id, article_id, warehouse_id, occurred_at);

create table valuation.cost_of_sale_layer_consumptions (
  company_id text not null,
  cost_of_sale_record_id text not null,
  sequence integer not null,
  layer_id text not null,
  quantity text not null,
  cost_minor_units bigint not null,
  currency_code text not null,
  currency_scale smallint not null,
  primary key (company_id, cost_of_sale_record_id, sequence),
  constraint cost_of_sale_layer_consumptions_layer_key unique (
    company_id, cost_of_sale_record_id, layer_id
  ),
  constraint cost_of_sale_layer_consumptions_record_fk foreign key (company_id, cost_of_sale_record_id)
    references valuation.cost_of_sale_records (company_id, id),
  constraint cost_of_sale_layer_consumptions_text_check check (
    btrim(company_id) <> '' and btrim(cost_of_sale_record_id) <> '' and btrim(layer_id) <> ''
  ),
  constraint cost_of_sale_layer_consumptions_quantity_check check (
    quantity ~ '^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$' and quantity::numeric > 0
  ),
  constraint cost_of_sale_layer_consumptions_cost_check check (
    cost_minor_units >= 0 and currency_code ~ '^[A-Z]{3}$' and currency_scale between 0 and 6
  ),
  constraint cost_of_sale_layer_consumptions_sequence_check check (sequence >= 0)
);

create table valuation.cost_adjustments (
  company_id text not null,
  id text not null,
  article_id text not null,
  warehouse_id text not null,
  target_entry_id text,
  amount_minor_units bigint not null,
  currency_code text not null,
  currency_scale smallint not null,
  reason text not null,
  occurred_at timestamptz not null,
  recorded_at timestamptz not null,
  primary key (company_id, id),
  constraint cost_adjustments_text_check check (
    btrim(company_id) <> '' and btrim(id) <> '' and btrim(article_id) <> ''
    and btrim(warehouse_id) <> '' and btrim(reason) <> ''
    and (target_entry_id is null or btrim(target_entry_id) <> '')
  ),
  constraint cost_adjustments_amount_check check (
    amount_minor_units <> 0 and currency_code ~ '^[A-Z]{3}$' and currency_scale between 0 and 6
  )
);

create index cost_adjustments_order_idx
  on valuation.cost_adjustments (company_id, occurred_at asc, id collate "C" asc);
create index cost_adjustments_movement_idx
  on valuation.cost_adjustments (company_id, article_id, warehouse_id, occurred_at);

create table valuation.closed_periods (
  company_id text not null,
  id text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  closed_at timestamptz not null,
  primary key (company_id, id),
  constraint closed_periods_text_check check (btrim(company_id) <> '' and btrim(id) <> ''),
  constraint closed_periods_window_check check (starts_at < ends_at)
);

alter table valuation.method_configs enable row level security;
alter table valuation.method_configs force row level security;
create policy tenant_isolation on valuation.method_configs
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table valuation.settings enable row level security;
alter table valuation.settings force row level security;
create policy tenant_isolation on valuation.settings
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table valuation.weighted_average_states enable row level security;
alter table valuation.weighted_average_states force row level security;
create policy tenant_isolation on valuation.weighted_average_states
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table valuation.cost_entries enable row level security;
alter table valuation.cost_entries force row level security;
create policy tenant_isolation on valuation.cost_entries
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table valuation.cost_layers enable row level security;
alter table valuation.cost_layers force row level security;
create policy tenant_isolation on valuation.cost_layers
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table valuation.cost_of_sale_records enable row level security;
alter table valuation.cost_of_sale_records force row level security;
create policy tenant_isolation on valuation.cost_of_sale_records
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table valuation.cost_of_sale_layer_consumptions enable row level security;
alter table valuation.cost_of_sale_layer_consumptions force row level security;
create policy tenant_isolation on valuation.cost_of_sale_layer_consumptions
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table valuation.cost_adjustments enable row level security;
alter table valuation.cost_adjustments force row level security;
create policy tenant_isolation on valuation.cost_adjustments
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table valuation.closed_periods enable row level security;
alter table valuation.closed_periods force row level security;
create policy tenant_isolation on valuation.closed_periods
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
