-- 0007 · Cumplimiento fisico: entregas de venta, sus lineas y acumulados por linea de venta.
--
-- deliveries registra un hecho de entrega por venta confirmada; delivery_lines referencia la linea
-- comercial de origen con cantidad entera positiva, almacen y lotes explicitos opcionales.
-- sale_line_delivery_totals mantiene el acumulado entregado por linea de venta para bloquear
-- sobreentrega bajo concurrencia. Todas las tablas llevan company_id, PK/FK compuestas, checks y
-- RLS ENABLE + FORCE con using/with check sobre app.company_id.

create table billing.deliveries (
  company_id text not null,
  id text not null,
  sale_id text not null,
  occurred_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (company_id, id),
  constraint deliveries_id_sale_unique unique (company_id, id, sale_id),
  constraint deliveries_sale_fk foreign key (company_id, sale_id)
    references billing.sales (company_id, id),
  constraint deliveries_text_check check (
    length(btrim(id)) > 0 and length(btrim(sale_id)) > 0
  )
);

create index deliveries_list_idx on billing.deliveries (company_id, id);
create index deliveries_sale_idx on billing.deliveries (company_id, sale_id, id);

create table billing.delivery_lines (
  company_id text not null,
  delivery_id text not null,
  sale_id text not null,
  sale_line_id text not null,
  position integer not null,
  quantity numeric not null,
  warehouse_id text not null,
  lots jsonb,
  primary key (company_id, delivery_id, sale_line_id),
  constraint delivery_lines_position_unique unique (company_id, delivery_id, position),
  constraint delivery_lines_delivery_fk foreign key (company_id, delivery_id, sale_id)
    references billing.deliveries (company_id, id, sale_id),
  constraint delivery_lines_sale_line_fk foreign key (company_id, sale_id, sale_line_id)
    references billing.sale_lines (company_id, sale_id, line_id),
  constraint delivery_lines_position_non_negative check (position >= 0),
  constraint delivery_lines_quantity_positive check (quantity > 0),
  constraint delivery_lines_quantity_integer check (quantity = trunc(quantity)),
  constraint delivery_lines_quantity_scale_check check (scale(quantity) <= 12),
  constraint delivery_lines_text_check check (
    length(btrim(delivery_id)) > 0
    and length(btrim(sale_id)) > 0
    and length(btrim(sale_line_id)) > 0
    and length(btrim(warehouse_id)) > 0
  ),
  constraint delivery_lines_lots_check check (lots is null or jsonb_typeof(lots) = 'array')
);

create index delivery_lines_sale_idx
  on billing.delivery_lines (company_id, sale_id, sale_line_id);

create table billing.sale_line_delivery_totals (
  company_id text not null,
  sale_id text not null,
  sale_line_id text not null,
  delivered_quantity numeric not null default 0,
  updated_at timestamptz not null default now(),
  primary key (company_id, sale_id, sale_line_id),
  constraint sale_line_delivery_totals_line_fk foreign key (company_id, sale_id, sale_line_id)
    references billing.sale_lines (company_id, sale_id, line_id),
  constraint sale_line_delivery_totals_non_negative check (delivered_quantity >= 0),
  constraint sale_line_delivery_totals_integer check (delivered_quantity = trunc(delivered_quantity)),
  constraint sale_line_delivery_totals_scale_check check (scale(delivered_quantity) <= 12)
);

alter table billing.deliveries enable row level security;
alter table billing.deliveries force row level security;

create policy tenant_isolation on billing.deliveries
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.delivery_lines enable row level security;
alter table billing.delivery_lines force row level security;

create policy tenant_isolation on billing.delivery_lines
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.sale_line_delivery_totals enable row level security;
alter table billing.sale_line_delivery_totals force row level security;

create policy tenant_isolation on billing.sale_line_delivery_totals
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
