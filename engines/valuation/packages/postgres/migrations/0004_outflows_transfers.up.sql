-- 0004 · Salidas no-venta, transferencias de costo y sus consumos de capas FIFO.
--
-- Las tablas nuevas llevan company_id, PK/unique/FK compuestas por empresa, checks de dominio,
-- indices por filtro de consulta y RLS forzada por app.company_id. Las capas creadas por una
-- transferencia FIFO usan un entry_id derivado del id de la transferencia (no de cost_entries), por
-- eso se libera cost_layers_entry_fk: la integridad de esas capas la gobierna el registro de
-- transferencia y su consumo.
alter table valuation.cost_layers drop constraint cost_layers_entry_fk;

create table valuation.cost_outflow_records (
  company_id text not null,
  id text not null,
  purpose text not null,
  article_id text not null,
  warehouse_id text not null,
  source_kind text not null,
  source_reference_id text not null,
  quantity text not null,
  cost_minor_units bigint not null,
  currency_code text not null,
  currency_scale smallint not null,
  method text not null,
  target_entry_id text,
  occurred_at timestamptz not null,
  recorded_at timestamptz not null,
  primary key (company_id, id),
  constraint cost_outflow_records_source_key unique (company_id, source_kind, source_reference_id),
  constraint cost_outflow_records_purpose_check check (
    purpose in ('loss', 'service-consumption', 'purchase-return')
  ),
  constraint cost_outflow_records_source_kind_check check (
    source_kind in ('purchase', 'movement', 'manual')
  ),
  constraint cost_outflow_records_method_check check (method in ('weighted-average', 'fifo')),
  constraint cost_outflow_records_text_check check (
    btrim(company_id) <> '' and btrim(id) <> '' and btrim(article_id) <> ''
    and btrim(warehouse_id) <> '' and btrim(source_reference_id) <> ''
    and (target_entry_id is null or btrim(target_entry_id) <> '')
  ),
  constraint cost_outflow_records_target_check check (
    purpose = 'purchase-return' or target_entry_id is null
  ),
  constraint cost_outflow_records_quantity_check check (
    quantity ~ '^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$' and quantity::numeric > 0
  ),
  constraint cost_outflow_records_cost_check check (
    cost_minor_units >= 0 and currency_code ~ '^[A-Z]{3}$' and currency_scale between 0 and 6
  )
);

create index cost_outflow_records_period_idx
  on valuation.cost_outflow_records (company_id, purpose, occurred_at asc, id collate "C" asc);
create index cost_outflow_records_movement_idx
  on valuation.cost_outflow_records (company_id, article_id, warehouse_id, occurred_at);

create table valuation.cost_outflow_consumptions (
  company_id text not null,
  cost_outflow_record_id text not null,
  sequence integer not null,
  layer_id text not null,
  quantity text not null,
  cost_minor_units bigint not null,
  currency_code text not null,
  currency_scale smallint not null,
  primary key (company_id, cost_outflow_record_id, sequence),
  constraint cost_outflow_consumptions_layer_key unique (
    company_id, cost_outflow_record_id, layer_id
  ),
  constraint cost_outflow_consumptions_record_fk foreign key (company_id, cost_outflow_record_id)
    references valuation.cost_outflow_records (company_id, id),
  constraint cost_outflow_consumptions_text_check check (
    btrim(company_id) <> '' and btrim(cost_outflow_record_id) <> '' and btrim(layer_id) <> ''
  ),
  constraint cost_outflow_consumptions_quantity_check check (
    quantity ~ '^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$' and quantity::numeric > 0
  ),
  constraint cost_outflow_consumptions_cost_check check (
    cost_minor_units >= 0 and currency_code ~ '^[A-Z]{3}$' and currency_scale between 0 and 6
  ),
  constraint cost_outflow_consumptions_sequence_check check (sequence >= 0)
);

create table valuation.cost_transfer_records (
  company_id text not null,
  id text not null,
  article_id text not null,
  origin_warehouse_id text not null,
  destination_warehouse_id text not null,
  source_kind text not null,
  source_reference_id text not null,
  quantity text not null,
  cost_minor_units bigint not null,
  currency_code text not null,
  currency_scale smallint not null,
  origin_method text not null,
  destination_method text not null,
  occurred_at timestamptz not null,
  recorded_at timestamptz not null,
  primary key (company_id, id),
  constraint cost_transfer_records_source_key unique (company_id, source_kind, source_reference_id),
  constraint cost_transfer_records_warehouses_check check (
    origin_warehouse_id <> destination_warehouse_id
  ),
  constraint cost_transfer_records_source_kind_check check (
    source_kind in ('purchase', 'movement', 'manual')
  ),
  constraint cost_transfer_records_method_check check (
    origin_method in ('weighted-average', 'fifo')
    and destination_method in ('weighted-average', 'fifo')
  ),
  constraint cost_transfer_records_text_check check (
    btrim(company_id) <> '' and btrim(id) <> '' and btrim(article_id) <> ''
    and btrim(origin_warehouse_id) <> '' and btrim(destination_warehouse_id) <> ''
    and btrim(source_reference_id) <> ''
  ),
  constraint cost_transfer_records_quantity_check check (
    quantity ~ '^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$' and quantity::numeric > 0
  ),
  constraint cost_transfer_records_cost_check check (
    cost_minor_units >= 0 and currency_code ~ '^[A-Z]{3}$' and currency_scale between 0 and 6
  )
);

create index cost_transfer_records_period_idx
  on valuation.cost_transfer_records (company_id, occurred_at asc, id collate "C" asc);
create index cost_transfer_records_origin_idx
  on valuation.cost_transfer_records (company_id, article_id, origin_warehouse_id, occurred_at);
create index cost_transfer_records_destination_idx
  on valuation.cost_transfer_records
  (company_id, article_id, destination_warehouse_id, occurred_at);

create table valuation.cost_transfer_consumptions (
  company_id text not null,
  cost_transfer_record_id text not null,
  sequence integer not null,
  layer_id text not null,
  quantity text not null,
  cost_minor_units bigint not null,
  currency_code text not null,
  currency_scale smallint not null,
  primary key (company_id, cost_transfer_record_id, sequence),
  constraint cost_transfer_consumptions_layer_key unique (
    company_id, cost_transfer_record_id, layer_id
  ),
  constraint cost_transfer_consumptions_record_fk foreign key (company_id, cost_transfer_record_id)
    references valuation.cost_transfer_records (company_id, id),
  constraint cost_transfer_consumptions_text_check check (
    btrim(company_id) <> '' and btrim(cost_transfer_record_id) <> '' and btrim(layer_id) <> ''
  ),
  constraint cost_transfer_consumptions_quantity_check check (
    quantity ~ '^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$' and quantity::numeric > 0
  ),
  constraint cost_transfer_consumptions_cost_check check (
    cost_minor_units >= 0 and currency_code ~ '^[A-Z]{3}$' and currency_scale between 0 and 6
  ),
  constraint cost_transfer_consumptions_sequence_check check (sequence >= 0)
);

alter table valuation.cost_outflow_records enable row level security;
alter table valuation.cost_outflow_records force row level security;
create policy tenant_isolation on valuation.cost_outflow_records
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table valuation.cost_outflow_consumptions enable row level security;
alter table valuation.cost_outflow_consumptions force row level security;
create policy tenant_isolation on valuation.cost_outflow_consumptions
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table valuation.cost_transfer_records enable row level security;
alter table valuation.cost_transfer_records force row level security;
create policy tenant_isolation on valuation.cost_transfer_records
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table valuation.cost_transfer_consumptions enable row level security;
alter table valuation.cost_transfer_consumptions force row level security;
create policy tenant_isolation on valuation.cost_transfer_consumptions
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
