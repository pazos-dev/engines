-- 0008 · Recepciones de compra: cabecera, lineas y acumulado por linea de compra.
--
-- goods_receipts registra un hecho de recepcion por compra confirmada; goods_receipt_lines
-- referencia la linea comercial de origen con cantidad entera positiva, almacen y lotes explicitos.
-- purchase_line_receipt_totals mantiene el acumulado recibido por linea para bloquear
-- sobrerrecepcion bajo concurrencia. Todas las tablas llevan company_id, PK/unique/FK compuestas,
-- checks y RLS ENABLE + FORCE con using/with check sobre app.company_id.

create table billing.goods_receipts (
  company_id text not null,
  id text not null,
  purchase_id text not null,
  invoice_id text,
  occurred_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (company_id, id),
  constraint goods_receipts_id_purchase_unique unique (company_id, id, purchase_id),
  constraint goods_receipts_purchase_fk foreign key (company_id, purchase_id)
    references billing.purchases (company_id, id),
  constraint goods_receipts_invoice_fk foreign key (company_id, invoice_id)
    references billing.invoices (company_id, id),
  constraint goods_receipts_text_check check (
    length(btrim(id)) > 0 and length(btrim(purchase_id)) > 0
  )
);

create index goods_receipts_list_idx on billing.goods_receipts (company_id, id);
create index goods_receipts_purchase_idx on billing.goods_receipts (company_id, purchase_id, id);

create table billing.goods_receipt_lines (
  company_id text not null,
  receipt_id text not null,
  purchase_id text not null,
  purchase_line_id text not null,
  position integer not null,
  quantity numeric not null,
  warehouse_id text not null,
  lots jsonb,
  primary key (company_id, receipt_id, purchase_line_id),
  constraint goods_receipt_lines_position_unique unique (company_id, receipt_id, position),
  constraint goods_receipt_lines_receipt_fk foreign key (company_id, receipt_id, purchase_id)
    references billing.goods_receipts (company_id, id, purchase_id),
  constraint goods_receipt_lines_purchase_line_fk
    foreign key (company_id, purchase_id, purchase_line_id)
    references billing.purchase_lines (company_id, purchase_id, line_id),
  constraint goods_receipt_lines_position_non_negative check (position >= 0),
  constraint goods_receipt_lines_quantity_positive check (quantity > 0),
  constraint goods_receipt_lines_quantity_integer check (quantity = trunc(quantity)),
  constraint goods_receipt_lines_quantity_scale_check check (scale(quantity) <= 12),
  constraint goods_receipt_lines_text_check check (
    length(btrim(receipt_id)) > 0
    and length(btrim(purchase_id)) > 0
    and length(btrim(purchase_line_id)) > 0
    and length(btrim(warehouse_id)) > 0
  ),
  constraint goods_receipt_lines_lots_check check (lots is null or jsonb_typeof(lots) = 'array')
);

create index goods_receipt_lines_purchase_idx
  on billing.goods_receipt_lines (company_id, purchase_id, purchase_line_id);

create table billing.purchase_line_receipt_totals (
  company_id text not null,
  purchase_id text not null,
  purchase_line_id text not null,
  received_quantity numeric not null default 0,
  updated_at timestamptz not null default now(),
  primary key (company_id, purchase_id, purchase_line_id),
  constraint purchase_line_receipt_totals_line_fk
    foreign key (company_id, purchase_id, purchase_line_id)
    references billing.purchase_lines (company_id, purchase_id, line_id),
  constraint purchase_line_receipt_totals_non_negative check (received_quantity >= 0),
  constraint purchase_line_receipt_totals_integer
    check (received_quantity = trunc(received_quantity)),
  constraint purchase_line_receipt_totals_scale_check check (scale(received_quantity) <= 12)
);

alter table billing.goods_receipts enable row level security;
alter table billing.goods_receipts force row level security;

create policy tenant_isolation on billing.goods_receipts
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.goods_receipt_lines enable row level security;
alter table billing.goods_receipt_lines force row level security;

create policy tenant_isolation on billing.goods_receipt_lines
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.purchase_line_receipt_totals enable row level security;
alter table billing.purchase_line_receipt_totals force row level security;

create policy tenant_isolation on billing.purchase_line_receipt_totals
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
