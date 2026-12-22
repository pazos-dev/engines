-- 0006 · Emision de facturas: numero/serie, fechas congeladas y obligaciones de pago inmutables.
--
-- invoices suma number, issued_at y accounting_date con estado 'issued' y unicidad de numero por
-- serie; triggers impiden reescribir el contenido economico de una factura emitida o sus lineas y
-- fuentes. payment_obligations guarda las cuotas por cobrar/pagar con importe exacto, vencimiento,
-- secuencia unica por factura, FK compuesta, checks y RLS ENABLE + FORCE; sus filas son inmutables.

alter table billing.invoices
  add column number integer,
  add column issued_at timestamptz,
  add column accounting_date date;

alter table billing.invoices drop constraint invoices_status_check;
alter table billing.invoices add constraint invoices_status_check check (status in ('draft', 'issued'));

alter table billing.invoices add constraint invoices_number_check check (
  number is null or (number >= 1 and number <= 999999999 and series_id is not null)
);

alter table billing.invoices add constraint invoices_issue_state_check check (
  (status = 'draft' and issued_at is null and accounting_date is null and number is null)
  or (status = 'issued' and issued_at is not null and accounting_date is not null)
);

create unique index invoices_series_number_unique
  on billing.invoices (company_id, series_id, number)
  where number is not null;

create function billing.guard_invoice_immutability() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'issued' then
      raise exception 'issued invoice % is immutable', old.id using errcode = '23514';
    end if;
    return old;
  end if;
  if old.status = 'issued' then
    raise exception 'issued invoice % is immutable', old.id using errcode = '23514';
  end if;
  if new.status = 'issued' then
    if new.direction is distinct from old.direction
      or new.revision is distinct from old.revision
      or new.party_id is distinct from old.party_id
      or new.counterparty is distinct from old.counterparty
      or new.currency_code is distinct from old.currency_code
      or new.currency_scale is distinct from old.currency_scale
      or new.prices_include_taxes is distinct from old.prices_include_taxes
      or new.issuer_snapshot is distinct from old.issuer_snapshot
      or new.series_id is distinct from old.series_id
      or new.supplier_voucher is distinct from old.supplier_voucher
    then
      raise exception 'invoice % issuance must not rewrite frozen content', old.id
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

create trigger invoices_guard_immutability
  before update or delete on billing.invoices
  for each row execute function billing.guard_invoice_immutability();

create function billing.guard_issued_invoice_children() returns trigger
language plpgsql as $$
declare
  parent_status text;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    select status into parent_status
      from billing.invoices
     where company_id = old.company_id and id = old.invoice_id;
    if parent_status = 'issued' then
      raise exception 'issued invoice % lines and sources are immutable', old.invoice_id
        using errcode = '23514';
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    select status into parent_status
      from billing.invoices
     where company_id = new.company_id and id = new.invoice_id;
    if parent_status = 'issued' then
      raise exception 'issued invoice % lines and sources are immutable', new.invoice_id
        using errcode = '23514';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger invoice_lines_guard_issued
  before insert or update or delete on billing.invoice_lines
  for each row execute function billing.guard_issued_invoice_children();

create trigger invoice_line_sources_guard_issued
  before insert or update or delete on billing.invoice_line_sources
  for each row execute function billing.guard_issued_invoice_children();

create table billing.payment_obligations (
  company_id text not null,
  id text not null,
  invoice_id text not null,
  direction text not null,
  party_id text not null,
  currency_code text not null,
  currency_scale integer not null,
  amount_minor bigint not null,
  due_date date not null,
  kind text not null default 'invoice',
  sequence integer not null,
  created_at timestamptz not null default now(),
  primary key (company_id, id),
  constraint payment_obligations_invoice_fk foreign key (company_id, invoice_id)
    references billing.invoices (company_id, id),
  constraint payment_obligations_invoice_sequence_unique unique (company_id, invoice_id, sequence),
  constraint payment_obligations_id_format check (id = invoice_id || '#' || sequence::text),
  constraint payment_obligations_direction_check check (direction in ('receivable', 'payable')),
  constraint payment_obligations_kind_check check (kind in ('invoice')),
  constraint payment_obligations_amount_positive check (amount_minor > 0),
  constraint payment_obligations_sequence_positive check (sequence >= 1),
  constraint payment_obligations_currency_scale_check check (currency_scale >= 0),
  constraint payment_obligations_text_check check (
    length(btrim(id)) > 0
    and length(btrim(invoice_id)) > 0
    and length(btrim(party_id)) > 0
    and length(btrim(currency_code)) > 0
  )
);

create index payment_obligations_invoice_idx
  on billing.payment_obligations (company_id, invoice_id, sequence);

create function billing.reject_payment_obligation_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'payment obligation % is immutable', old.id using errcode = '23514';
end;
$$;

create trigger payment_obligations_immutable
  before update or delete on billing.payment_obligations
  for each row execute function billing.reject_payment_obligation_mutation();

alter table billing.payment_obligations enable row level security;
alter table billing.payment_obligations force row level security;

create policy tenant_isolation on billing.payment_obligations
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
