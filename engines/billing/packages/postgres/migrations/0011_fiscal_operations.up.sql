-- 0011 · Operaciones fiscales independientes, configuracion por empresa/tipo y numeracion externa.
--
-- fiscal_settings guarda si un tipo de documento requiere autorizacion fiscal por empresa (default
-- not-required). fiscal_operations conserva un registro independiente por documento (operation_id =
-- document_id; la validacion polimorfica factura/nota vive en la aplicacion, no hay FK polimorfica)
-- con estado, intentos, errores, evidencia JSONB sin secretos y resultado terminal inmutable.
-- Los triggers de facturas y notas permiten completar una sola vez el numero de series externas sin
-- tocar el contenido economico; la migracion hace backfill de comprobantes emitidos como not-required.

create table billing.fiscal_settings (
  company_id text not null,
  document_kind text not null,
  fiscal_required boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (company_id, document_kind),
  constraint fiscal_settings_document_kind_check check (
    document_kind in (
      'sale-invoice',
      'purchase-invoice',
      'sale-credit-note',
      'sale-debit-note',
      'purchase-credit-note',
      'purchase-debit-note'
    )
  ),
  constraint fiscal_settings_text_check check (length(btrim(document_kind)) > 0)
);

create table billing.fiscal_operations (
  company_id text not null,
  operation_id text not null,
  document_id text not null,
  document_kind text not null,
  status text not null default 'not-required',
  attempts integer not null default 0,
  last_error text,
  authorization_code text,
  authorized_at timestamptz,
  fiscal_number integer,
  rejection_code text,
  evidence jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, operation_id),
  constraint fiscal_operations_document_unique unique (company_id, document_id),
  constraint fiscal_operations_identity_check check (operation_id = document_id),
  constraint fiscal_operations_document_kind_check check (
    document_kind in (
      'sale-invoice',
      'purchase-invoice',
      'sale-credit-note',
      'sale-debit-note',
      'purchase-credit-note',
      'purchase-debit-note'
    )
  ),
  constraint fiscal_operations_status_check check (
    status in ('not-required', 'pending', 'requesting', 'authorized', 'rejected')
  ),
  constraint fiscal_operations_attempts_non_negative check (attempts >= 0),
  constraint fiscal_operations_fiscal_number_check check (
    fiscal_number is null or (fiscal_number >= 1 and fiscal_number <= 999999999)
  ),
  constraint fiscal_operations_evidence_check check (
    evidence is null or jsonb_typeof(evidence) = 'object'
  ),
  constraint fiscal_operations_text_check check (
    length(btrim(operation_id)) > 0
    and length(btrim(document_id)) > 0
    and (last_error is null or length(btrim(last_error)) > 0)
    and (authorization_code is null or length(btrim(authorization_code)) > 0)
    and (rejection_code is null or length(btrim(rejection_code)) > 0)
  ),
  constraint fiscal_operations_state_check check (
    (
      status in ('not-required', 'pending')
      and attempts = 0
      and last_error is null
      and authorization_code is null
      and authorized_at is null
      and fiscal_number is null
      and rejection_code is null
      and evidence is null
    )
    or (
      status = 'requesting'
      and authorization_code is null
      and authorized_at is null
      and fiscal_number is null
      and rejection_code is null
      and evidence is null
    )
    or (
      status = 'authorized'
      and authorization_code is not null
      and authorized_at is not null
      and fiscal_number is not null
      and last_error is null
      and rejection_code is null
    )
    or (
      status = 'rejected'
      and last_error is not null
      and authorization_code is null
      and authorized_at is null
      and fiscal_number is null
    )
  )
);

create index fiscal_operations_list_idx
  on billing.fiscal_operations (company_id, operation_id);
create index fiscal_operations_status_idx
  on billing.fiscal_operations (company_id, status, operation_id);
create index fiscal_operations_kind_idx
  on billing.fiscal_operations (company_id, document_kind, operation_id);

create function billing.guard_fiscal_operation_mutation() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'fiscal operation % is durable and cannot be deleted', old.operation_id
      using errcode = '23514';
  end if;
  if new.operation_id is distinct from old.operation_id
    or new.document_id is distinct from old.document_id
    or new.document_kind is distinct from old.document_kind
  then
    raise exception 'fiscal operation % identity is immutable', old.operation_id
      using errcode = '23514';
  end if;
  if old.status in ('not-required', 'authorized', 'rejected') then
    raise exception 'fiscal operation % is terminal and immutable', old.operation_id
      using errcode = '23514';
  end if;
  if old.status = 'pending' and new.status <> 'requesting' then
    raise exception 'fiscal operation % cannot transition from % to %',
      old.operation_id, old.status, new.status
      using errcode = '23514';
  end if;
  if old.status = 'requesting' and new.status not in ('requesting', 'authorized', 'rejected') then
    raise exception 'fiscal operation % cannot transition from % to %',
      old.operation_id, old.status, new.status
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger fiscal_operations_guard_mutation
  before update or delete on billing.fiscal_operations
  for each row execute function billing.guard_fiscal_operation_mutation();

create or replace function billing.guard_invoice_immutability() returns trigger
language plpgsql as $$
declare
  v_numbering text;
begin
  if tg_op = 'DELETE' then
    if old.status = 'issued' then
      raise exception 'issued invoice % is immutable', old.id using errcode = '23514';
    end if;
    return old;
  end if;
  if old.status = 'issued' then
    if old.number is null
      and new.number is not null
      and new.id is not distinct from old.id
      and new.status = 'issued'
      and new.direction is not distinct from old.direction
      and new.revision is not distinct from old.revision
      and new.party_id is not distinct from old.party_id
      and new.counterparty is not distinct from old.counterparty
      and new.currency_code is not distinct from old.currency_code
      and new.currency_scale is not distinct from old.currency_scale
      and new.prices_include_taxes is not distinct from old.prices_include_taxes
      and new.issuer_snapshot is not distinct from old.issuer_snapshot
      and new.series_id is not distinct from old.series_id
      and new.supplier_voucher is not distinct from old.supplier_voucher
      and new.issued_at is not distinct from old.issued_at
      and new.accounting_date is not distinct from old.accounting_date
    then
      select numbering into v_numbering
        from billing.document_series
       where company_id = old.company_id and id = old.series_id;
      if v_numbering = 'external' then
        return new;
      end if;
    end if;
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

create or replace function billing.reject_note_mutation() returns trigger
language plpgsql as $$
declare
  v_numbering text;
begin
  if tg_op = 'DELETE' then
    raise exception 'note % is immutable', old.id using errcode = '23514';
  end if;
  if old.number is null
    and new.number is not null
    and new.company_id is not distinct from old.company_id
    and new.id is not distinct from old.id
    and new.kind is not distinct from old.kind
    and new.direction is not distinct from old.direction
    and new.source_invoice_id is not distinct from old.source_invoice_id
    and new.series_id is not distinct from old.series_id
    and new.issued_at is not distinct from old.issued_at
    and new.accounting_date is not distinct from old.accounting_date
    and new.party_id is not distinct from old.party_id
    and new.counterparty is not distinct from old.counterparty
    and new.currency_code is not distinct from old.currency_code
    and new.currency_scale is not distinct from old.currency_scale
    and new.prices_include_taxes is not distinct from old.prices_include_taxes
    and new.issuer_snapshot is not distinct from old.issuer_snapshot
    and new.supplier_voucher is not distinct from old.supplier_voucher
    and new.reason is not distinct from old.reason
    and new.actor_id is not distinct from old.actor_id
    and new.return_id is not distinct from old.return_id
    and new.net_minor is not distinct from old.net_minor
    and new.taxes_minor is not distinct from old.taxes_minor
    and new.total_minor is not distinct from old.total_minor
    and new.created_at is not distinct from old.created_at
  then
    select numbering into v_numbering
      from billing.document_series
     where company_id = old.company_id and id = old.series_id;
    if v_numbering = 'external' then
      return new;
    end if;
  end if;
  raise exception 'note % is immutable', old.id using errcode = '23514';
end;
$$;

-- El backfill corre como owner de las migraciones y necesita ver todos los tenants.
alter table billing.invoices no force row level security;
alter table billing.notes no force row level security;

insert into billing.fiscal_operations
  (company_id, operation_id, document_id, document_kind, status, attempts)
select
  company_id,
  id,
  id,
  case when direction = 'sale' then 'sale-invoice' else 'purchase-invoice' end,
  'not-required',
  0
from billing.invoices
where status = 'issued';

insert into billing.fiscal_operations
  (company_id, operation_id, document_id, document_kind, status, attempts)
select
  company_id,
  id,
  id,
  direction || '-' || case when kind = 'credit' then 'credit-note' else 'debit-note' end,
  'not-required',
  0
from billing.notes;

alter table billing.invoices force row level security;
alter table billing.notes force row level security;

alter table billing.fiscal_settings enable row level security;
alter table billing.fiscal_settings force row level security;

create policy tenant_isolation on billing.fiscal_settings
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.fiscal_operations enable row level security;
alter table billing.fiscal_operations force row level security;

create policy tenant_isolation on billing.fiscal_operations
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
