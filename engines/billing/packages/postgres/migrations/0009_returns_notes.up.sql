-- 0009 · Devoluciones fisicas y notas de credito/debito de venta y compra.
--
-- returns/return_lines registran devoluciones de cliente o a proveedor con destino explicito y
-- acumulados por linea comercial; notes/note_lines registran notas emitidas inmutables con
-- snapshot historico de la linea de factura origen; invoice_line_credit_totals bloquea el credito
-- acumulado por linea. payment_obligations admite notas propias sin tocar obligaciones historicas
-- y document_series incorpora los tipos de nota de compra. Todas las tablas llevan company_id,
-- PK/unique/FK compuestas, checks y RLS ENABLE + FORCE.

alter table billing.document_series drop constraint document_series_type_check;
alter table billing.document_series add constraint document_series_type_check check (
  document_type in (
    'sale-invoice',
    'sale-credit-note',
    'sale-debit-note',
    'purchase-invoice',
    'purchase-credit-note',
    'purchase-debit-note'
  )
);

create table billing.returns (
  company_id text not null,
  id text not null,
  direction text not null,
  sale_id text,
  purchase_id text,
  reason text not null,
  actor_id text not null,
  occurred_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (company_id, id),
  constraint returns_direction_check check (direction in ('customer', 'supplier')),
  constraint returns_source_check check (
    (direction = 'customer' and sale_id is not null and purchase_id is null)
    or (direction = 'supplier' and purchase_id is not null and sale_id is null)
  ),
  constraint returns_sale_fk foreign key (company_id, sale_id)
    references billing.sales (company_id, id),
  constraint returns_purchase_fk foreign key (company_id, purchase_id)
    references billing.purchases (company_id, id),
  constraint returns_text_check check (
    length(btrim(id)) > 0
    and length(btrim(reason)) > 0
    and length(btrim(actor_id)) > 0
  )
);

create index returns_list_idx on billing.returns (company_id, id);
create index returns_sale_idx on billing.returns (company_id, sale_id, id);
create index returns_purchase_idx on billing.returns (company_id, purchase_id, id);

create table billing.return_lines (
  company_id text not null,
  return_id text not null,
  direction text not null,
  sale_id text,
  purchase_id text,
  source_line_id text not null,
  position integer not null,
  quantity numeric not null,
  warehouse_id text not null,
  lots jsonb,
  destination text not null,
  primary key (company_id, return_id, source_line_id),
  constraint return_lines_position_unique unique (company_id, return_id, position),
  constraint return_lines_return_fk foreign key (company_id, return_id)
    references billing.returns (company_id, id),
  constraint return_lines_direction_check check (direction in ('customer', 'supplier')),
  constraint return_lines_source_check check (
    (direction = 'customer' and sale_id is not null and purchase_id is null)
    or (direction = 'supplier' and purchase_id is not null and sale_id is null)
  ),
  constraint return_lines_sale_line_fk foreign key (company_id, sale_id, source_line_id)
    references billing.sale_lines (company_id, sale_id, line_id),
  constraint return_lines_purchase_line_fk
    foreign key (company_id, purchase_id, source_line_id)
    references billing.purchase_lines (company_id, purchase_id, line_id),
  constraint return_lines_position_non_negative check (position >= 0),
  constraint return_lines_quantity_positive check (quantity > 0),
  constraint return_lines_quantity_integer check (quantity = trunc(quantity)),
  constraint return_lines_quantity_scale_check check (scale(quantity) <= 12),
  constraint return_lines_text_check check (
    length(btrim(return_id)) > 0
    and length(btrim(source_line_id)) > 0
    and length(btrim(warehouse_id)) > 0
    and length(btrim(destination)) > 0
  ),
  constraint return_lines_lots_check check (lots is null or jsonb_typeof(lots) = 'array')
);

create index return_lines_source_idx
  on billing.return_lines (company_id, sale_id, source_line_id);
create index return_lines_purchase_idx
  on billing.return_lines (company_id, purchase_id, source_line_id);

create table billing.sale_line_return_totals (
  company_id text not null,
  sale_id text not null,
  sale_line_id text not null,
  returned_quantity numeric not null default 0,
  updated_at timestamptz not null default now(),
  primary key (company_id, sale_id, sale_line_id),
  constraint sale_line_return_totals_line_fk foreign key (company_id, sale_id, sale_line_id)
    references billing.sale_lines (company_id, sale_id, line_id),
  constraint sale_line_return_totals_non_negative check (returned_quantity >= 0),
  constraint sale_line_return_totals_integer check (returned_quantity = trunc(returned_quantity)),
  constraint sale_line_return_totals_scale_check check (scale(returned_quantity) <= 12)
);

create table billing.purchase_line_return_totals (
  company_id text not null,
  purchase_id text not null,
  purchase_line_id text not null,
  returned_quantity numeric not null default 0,
  updated_at timestamptz not null default now(),
  primary key (company_id, purchase_id, purchase_line_id),
  constraint purchase_line_return_totals_line_fk
    foreign key (company_id, purchase_id, purchase_line_id)
    references billing.purchase_lines (company_id, purchase_id, line_id),
  constraint purchase_line_return_totals_non_negative check (returned_quantity >= 0),
  constraint purchase_line_return_totals_integer
    check (returned_quantity = trunc(returned_quantity)),
  constraint purchase_line_return_totals_scale_check check (scale(returned_quantity) <= 12)
);

create table billing.notes (
  company_id text not null,
  id text not null,
  kind text not null,
  direction text not null,
  source_invoice_id text not null,
  series_id text,
  number integer,
  issued_at timestamptz not null,
  accounting_date date not null,
  party_id text not null,
  counterparty jsonb not null,
  currency_code text not null,
  currency_scale integer not null,
  prices_include_taxes boolean not null,
  issuer_snapshot jsonb not null,
  supplier_voucher jsonb,
  reason text not null,
  actor_id text not null,
  return_id text,
  net_minor bigint not null,
  taxes_minor bigint not null,
  total_minor bigint not null,
  created_at timestamptz not null default now(),
  primary key (company_id, id),
  constraint notes_id_invoice_unique unique (company_id, id, source_invoice_id),
  constraint notes_invoice_fk foreign key (company_id, source_invoice_id)
    references billing.invoices (company_id, id),
  constraint notes_series_fk foreign key (company_id, series_id)
    references billing.document_series (company_id, id),
  constraint notes_return_fk foreign key (company_id, return_id)
    references billing.returns (company_id, id),
  constraint notes_kind_check check (kind in ('credit', 'debit')),
  constraint notes_direction_check check (direction in ('sale', 'purchase')),
  constraint notes_number_check check (
    number is null or (number >= 1 and number <= 999999999 and series_id is not null)
  ),
  constraint notes_supplier_voucher_check check (
    (direction = 'purchase' and supplier_voucher is not null
      and jsonb_typeof(supplier_voucher) = 'object')
    or (direction = 'sale' and supplier_voucher is null)
  ),
  constraint notes_amounts_check check (
    net_minor >= 0 and taxes_minor >= 0 and total_minor > 0
    and total_minor = net_minor + taxes_minor
  ),
  constraint notes_currency_scale_check check (currency_scale >= 0),
  constraint notes_text_check check (
    length(btrim(id)) > 0
    and length(btrim(source_invoice_id)) > 0
    and length(btrim(party_id)) > 0
    and length(btrim(currency_code)) > 0
    and length(btrim(reason)) > 0
    and length(btrim(actor_id)) > 0
  ),
  constraint notes_counterparty_check check (jsonb_typeof(counterparty) = 'object'),
  constraint notes_issuer_check check (jsonb_typeof(issuer_snapshot) = 'object')
);

create unique index notes_series_number_unique
  on billing.notes (company_id, series_id, number)
  where number is not null;
create index notes_list_idx on billing.notes (company_id, id);
create index notes_invoice_idx on billing.notes (company_id, source_invoice_id, id);

create table billing.note_lines (
  company_id text not null,
  note_id text not null,
  invoice_id text not null,
  invoice_line_id text not null,
  position integer not null,
  source_total_minor bigint not null,
  amount_minor bigint not null,
  net_minor bigint not null,
  taxes_minor bigint not null,
  snapshot jsonb not null,
  taxes jsonb not null,
  primary key (company_id, note_id, invoice_line_id),
  constraint note_lines_position_unique unique (company_id, note_id, position),
  constraint note_lines_note_fk foreign key (company_id, note_id, invoice_id)
    references billing.notes (company_id, id, source_invoice_id),
  constraint note_lines_invoice_line_fk
    foreign key (company_id, invoice_id, invoice_line_id)
    references billing.invoice_lines (company_id, invoice_id, line_id),
  constraint note_lines_position_non_negative check (position >= 0),
  constraint note_lines_source_total_non_negative check (source_total_minor >= 0),
  constraint note_lines_amounts_check check (
    amount_minor > 0 and net_minor >= 0 and taxes_minor >= 0
    and amount_minor = net_minor + taxes_minor
  ),
  constraint note_lines_text_check check (
    length(btrim(note_id)) > 0
    and length(btrim(invoice_id)) > 0
    and length(btrim(invoice_line_id)) > 0
  ),
  constraint note_lines_snapshot_check check (jsonb_typeof(snapshot) = 'object'),
  constraint note_lines_taxes_check check (jsonb_typeof(taxes) = 'array')
);

create table billing.invoice_line_credit_totals (
  company_id text not null,
  invoice_id text not null,
  invoice_line_id text not null,
  eligible_minor bigint not null,
  credited_minor bigint not null default 0,
  credited_net_minor bigint not null default 0,
  credited_taxes jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (company_id, invoice_id, invoice_line_id),
  constraint invoice_line_credit_totals_line_fk
    foreign key (company_id, invoice_id, invoice_line_id)
    references billing.invoice_lines (company_id, invoice_id, line_id),
  constraint invoice_line_credit_totals_amounts_check check (
    eligible_minor >= 0
    and credited_minor >= 0
    and credited_net_minor >= 0
    and credited_minor <= eligible_minor
  ),
  constraint invoice_line_credit_totals_taxes_check check (jsonb_typeof(credited_taxes) = 'array')
);

alter table billing.payment_obligations alter column invoice_id drop not null;
alter table billing.payment_obligations add column note_id text;

alter table billing.payment_obligations drop constraint payment_obligations_kind_check;
alter table billing.payment_obligations add constraint payment_obligations_kind_check check (
  kind in ('invoice', 'credit-note', 'debit-note')
);

alter table billing.payment_obligations drop constraint payment_obligations_id_format;
alter table billing.payment_obligations add constraint payment_obligations_id_format check (
  id = coalesce(invoice_id, note_id) || '#' || sequence::text
);

alter table billing.payment_obligations add constraint payment_obligations_note_fk
  foreign key (company_id, note_id) references billing.notes (company_id, id);

alter table billing.payment_obligations add constraint payment_obligations_note_sequence_unique
  unique (company_id, note_id, sequence);

alter table billing.payment_obligations add constraint payment_obligations_reference_check check (
  (
    kind = 'invoice'
    and invoice_id is not null
    and note_id is null
  )
  or (
    kind in ('credit-note', 'debit-note')
    and note_id is not null
    and length(btrim(note_id)) > 0
    and invoice_id is null
  )
);

create function billing.reject_return_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'return % is immutable', old.id using errcode = '23514';
end;
$$;

create trigger returns_immutable
  before update or delete on billing.returns
  for each row execute function billing.reject_return_mutation();

create function billing.reject_return_line_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'return % lines are immutable', old.return_id using errcode = '23514';
end;
$$;

create trigger return_lines_immutable
  before update or delete on billing.return_lines
  for each row execute function billing.reject_return_line_mutation();

create function billing.reject_note_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'note % is immutable', old.id using errcode = '23514';
end;
$$;

create trigger notes_immutable
  before update or delete on billing.notes
  for each row execute function billing.reject_note_mutation();

create function billing.reject_note_line_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'note % lines are immutable', old.note_id using errcode = '23514';
end;
$$;

create trigger note_lines_immutable
  before update or delete on billing.note_lines
  for each row execute function billing.reject_note_line_mutation();

alter table billing.returns enable row level security;
alter table billing.returns force row level security;

create policy tenant_isolation on billing.returns
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.return_lines enable row level security;
alter table billing.return_lines force row level security;

create policy tenant_isolation on billing.return_lines
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.sale_line_return_totals enable row level security;
alter table billing.sale_line_return_totals force row level security;

create policy tenant_isolation on billing.sale_line_return_totals
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.purchase_line_return_totals enable row level security;
alter table billing.purchase_line_return_totals force row level security;

create policy tenant_isolation on billing.purchase_line_return_totals
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.notes enable row level security;
alter table billing.notes force row level security;

create policy tenant_isolation on billing.notes
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.note_lines enable row level security;
alter table billing.note_lines force row level security;

create policy tenant_isolation on billing.note_lines
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.invoice_line_credit_totals enable row level security;
alter table billing.invoice_line_credit_totals force row level security;

create policy tenant_isolation on billing.invoice_line_credit_totals
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
