-- 0001 · Base de Treasury: cuentas, movimientos, imputaciones, anulaciones, conciliacion,
-- idempotencia y outbox. Todas las tablas llevan company_id, PK/unique/FK compuestas, checks y
-- RLS ENABLE + FORCE. Los triggers de inmutabilidad y de tope de imputacion son la ultima barrera
-- de concurrencia; el adaptador ademas bloquea origen y obligacion en orden determinista.
--
-- Recuperacion: si una migracion falla a mitad, el runner revierte la transaccion completa y no
-- registra la version; volver a correrla reintenta desde cero.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'erp_outbox_coordinator') then
    create role erp_outbox_coordinator nologin nosuperuser nocreatedb nocreaterole nobypassrls;
  end if;
end
$$;

create table treasury.accounts (
  company_id text not null,
  id text not null,
  kind text not null,
  currency_code text not null,
  currency_scale integer not null,
  state text not null default 'active',
  accounting_reference text,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (company_id, id),
  constraint accounts_kind_check check (kind in ('cash', 'bank')),
  constraint accounts_state_check check (state in ('active', 'closed')),
  constraint accounts_currency_check check (
    length(btrim(currency_code)) > 0 and currency_scale between 0 and 6
  ),
  constraint accounts_text_check check (
    length(btrim(company_id)) > 0
    and length(btrim(id)) > 0
    and (accounting_reference is null or length(btrim(accounting_reference)) > 0)
  )
);

create table treasury.payments (
  company_id text not null,
  id text not null,
  party_id text not null,
  account_id text,
  method text not null,
  date date not null,
  amount_minor bigint not null,
  currency_code text not null,
  currency_scale integer not null,
  external_reference text,
  state text not null default 'active',
  idempotency_key text not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (company_id, id),
  constraint payments_idempotency_unique unique (company_id, idempotency_key),
  constraint payments_account_fk foreign key (company_id, account_id)
    references treasury.accounts (company_id, id),
  constraint payments_method_check check (method in ('cash', 'transfer', 'card', 'check', 'other')),
  constraint payments_state_check check (state in ('active', 'cancelled')),
  constraint payments_amount_check check (amount_minor > 0),
  constraint payments_currency_check check (
    length(btrim(currency_code)) > 0 and currency_scale between 0 and 6
  ),
  constraint payments_text_check check (
    length(btrim(company_id)) > 0
    and length(btrim(id)) > 0
    and length(btrim(party_id)) > 0
    and length(btrim(idempotency_key)) > 0
    and (account_id is null or length(btrim(account_id)) > 0)
    and (external_reference is null or length(btrim(external_reference)) > 0)
  )
);

create index payments_list_idx on treasury.payments (company_id, date, id);

create table treasury.receipts (
  company_id text not null,
  id text not null,
  party_id text not null,
  account_id text,
  method text not null,
  date date not null,
  amount_minor bigint not null,
  currency_code text not null,
  currency_scale integer not null,
  external_reference text,
  state text not null default 'active',
  idempotency_key text not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (company_id, id),
  constraint receipts_idempotency_unique unique (company_id, idempotency_key),
  constraint receipts_account_fk foreign key (company_id, account_id)
    references treasury.accounts (company_id, id),
  constraint receipts_method_check check (method in ('cash', 'transfer', 'card', 'check', 'other')),
  constraint receipts_state_check check (state in ('active', 'cancelled')),
  constraint receipts_amount_check check (amount_minor > 0),
  constraint receipts_currency_check check (
    length(btrim(currency_code)) > 0 and currency_scale between 0 and 6
  ),
  constraint receipts_text_check check (
    length(btrim(company_id)) > 0
    and length(btrim(id)) > 0
    and length(btrim(party_id)) > 0
    and length(btrim(idempotency_key)) > 0
    and (account_id is null or length(btrim(account_id)) > 0)
    and (external_reference is null or length(btrim(external_reference)) > 0)
  )
);

create index receipts_list_idx on treasury.receipts (company_id, date, id);

create table treasury.allocations (
  company_id text not null,
  id text not null,
  idempotency_key text not null,
  source_kind text not null,
  payment_id text,
  receipt_id text,
  date date not null,
  amount_minor bigint not null,
  amount_currency_code text not null,
  amount_currency_scale integer not null,
  applied_amount_minor bigint not null,
  applied_currency_code text not null,
  applied_currency_scale integer not null,
  exchange_factor numeric,
  exchange_from_code text,
  exchange_from_scale integer,
  exchange_to_code text,
  exchange_to_scale integer,
  obligation_id text not null,
  obligation_party_id text not null,
  obligation_direction text not null,
  obligation_document_id text,
  obligation_installment_id text,
  obligation_due_date date,
  obligation_note_id text,
  obligation_amount_minor bigint not null,
  obligation_currency_code text not null,
  obligation_currency_scale integer not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (company_id, id),
  constraint allocations_idempotency_unique unique (company_id, idempotency_key),
  constraint allocations_payment_fk foreign key (company_id, payment_id)
    references treasury.payments (company_id, id),
  constraint allocations_receipt_fk foreign key (company_id, receipt_id)
    references treasury.receipts (company_id, id),
  constraint allocations_source_kind_check check (source_kind in ('payment', 'receipt')),
  constraint allocations_source_check check (
    (source_kind = 'payment' and payment_id is not null and receipt_id is null)
    or (source_kind = 'receipt' and receipt_id is not null and payment_id is null)
  ),
  constraint allocations_amounts_check check (
    amount_minor > 0
    and applied_amount_minor > 0
    and obligation_amount_minor >= 0
    and applied_amount_minor <= obligation_amount_minor
  ),
  constraint allocations_obligation_direction_check check (
    obligation_direction in ('receivable', 'payable')
  ),
  constraint allocations_direction_source_check check (
    (source_kind = 'payment' and obligation_direction = 'payable')
    or (source_kind = 'receipt' and obligation_direction = 'receivable')
  ),
  constraint allocations_currency_check check (
    length(btrim(amount_currency_code)) > 0
    and amount_currency_scale between 0 and 6
    and length(btrim(applied_currency_code)) > 0
    and applied_currency_scale between 0 and 6
    and length(btrim(obligation_currency_code)) > 0
    and obligation_currency_scale between 0 and 6
    and applied_currency_code = obligation_currency_code
    and applied_currency_scale = obligation_currency_scale
  ),
  constraint allocations_exchange_rate_check check (
    (
      exchange_factor is null
      and exchange_from_code is null
      and exchange_from_scale is null
      and exchange_to_code is null
      and exchange_to_scale is null
    )
    or (
      exchange_factor is not null
      and exchange_factor > 0
      and exchange_factor <> 'NaN'::numeric
      and scale(exchange_factor) <= 12
      and exchange_from_code is not null
      and length(btrim(exchange_from_code)) = 3
      and exchange_from_scale between 0 and 6
      and exchange_to_code is not null
      and length(btrim(exchange_to_code)) = 3
      and exchange_to_scale between 0 and 6
    )
  ),
  constraint allocations_text_check check (
    length(btrim(company_id)) > 0
    and length(btrim(id)) > 0
    and length(btrim(idempotency_key)) > 0
    and length(btrim(obligation_id)) > 0
    and length(btrim(obligation_party_id)) > 0
    and (obligation_document_id is null or length(btrim(obligation_document_id)) > 0)
    and (obligation_installment_id is null or length(btrim(obligation_installment_id)) > 0)
    and (obligation_note_id is null or length(btrim(obligation_note_id)) > 0)
  )
);

create index allocations_payment_idx on treasury.allocations (company_id, payment_id, id);
create index allocations_receipt_idx on treasury.allocations (company_id, receipt_id, id);
create index allocations_obligation_idx on treasury.allocations (company_id, obligation_id, id);

create table treasury.cancellations (
  company_id text not null,
  id text not null,
  target_kind text not null,
  target_id text not null,
  reason text not null,
  date date not null,
  amount_minor bigint not null,
  currency_code text not null,
  currency_scale integer not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (company_id, id),
  constraint cancellations_target_unique unique (company_id, target_kind, target_id),
  constraint cancellations_target_kind_check check (
    target_kind in ('payment', 'receipt', 'allocation')
  ),
  constraint cancellations_amount_check check (amount_minor > 0),
  constraint cancellations_currency_check check (
    length(btrim(currency_code)) > 0 and currency_scale between 0 and 6
  ),
  constraint cancellations_text_check check (
    length(btrim(company_id)) > 0
    and length(btrim(id)) > 0
    and length(btrim(target_id)) > 0
    and length(btrim(reason)) > 0
  )
);

create table treasury.reconciliations (
  company_id text not null,
  id text not null,
  target_kind text not null,
  target_id text not null,
  date date not null,
  statement_reference text,
  created_at timestamptz not null default clock_timestamp(),
  primary key (company_id, id),
  constraint reconciliations_target_unique unique (company_id, target_kind, target_id),
  constraint reconciliations_target_kind_check check (target_kind in ('payment', 'receipt')),
  constraint reconciliations_text_check check (
    length(btrim(company_id)) > 0
    and length(btrim(id)) > 0
    and length(btrim(target_id)) > 0
    and (statement_reference is null or length(btrim(statement_reference)) > 0)
  )
);

create table treasury.idempotency_keys (
  company_id text not null,
  scope text not null,
  operation text not null,
  key text not null,
  request_fingerprint text not null,
  status text not null,
  operation_id uuid not null default gen_random_uuid(),
  claim_id uuid,
  claimed_at timestamptz,
  result_ref text,
  result jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  expires_at timestamptz not null default (now() + interval '30 days'),
  primary key (company_id, scope, operation, key),
  constraint idempotency_keys_status_check check (status in ('in_progress', 'completed'))
);

create table treasury.outbox_message (
  producer text not null,
  id text not null,
  company_id text not null,
  topic text not null,
  aggregate_id text not null,
  payload jsonb not null,
  idempotency_key text not null,
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, producer, id),
  unique (company_id, topic, idempotency_key),
  constraint outbox_message_status_check check (status in ('pending', 'processing', 'done', 'failed')),
  constraint outbox_message_payload_version_check check (
    jsonb_typeof(payload) = 'object'
    and payload ? 'payloadVersion'
    and jsonb_typeof(payload -> 'payloadVersion') = 'number'
    and (payload ->> 'payloadVersion') ~ '^[1-9][0-9]*$'
  )
);

create table treasury.outbox_delivery (
  company_id text not null,
  producer text not null,
  message_id text not null,
  consumer text not null,
  status text not null default 'pending',
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  locked_by text,
  locked_until timestamptz,
  claim_id uuid,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, producer, message_id, consumer),
  constraint outbox_delivery_message_fk foreign key (company_id, producer, message_id)
    references treasury.outbox_message (company_id, producer, id),
  constraint outbox_delivery_status_check check (
    status in ('pending', 'processing', 'done', 'failed')
  ),
  constraint outbox_delivery_attempts_non_negative check (attempts >= 0)
);

create index outbox_delivery_claim_idx
  on treasury.outbox_delivery (company_id, consumer, status, available_at);

create function treasury.reject_row_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'treasury %.% rows are immutable', tg_table_schema, tg_table_name
    using errcode = '23514';
end;
$$;

create trigger payments_immutable
  before update or delete on treasury.payments
  for each row execute function treasury.reject_row_mutation();

create trigger receipts_immutable
  before update or delete on treasury.receipts
  for each row execute function treasury.reject_row_mutation();

create trigger allocations_immutable
  before update or delete on treasury.allocations
  for each row execute function treasury.reject_row_mutation();

create trigger cancellations_immutable
  before update or delete on treasury.cancellations
  for each row execute function treasury.reject_row_mutation();

create trigger reconciliations_immutable
  before update or delete on treasury.reconciliations
  for each row execute function treasury.reject_row_mutation();

create function treasury.enforce_movement_account() returns trigger
language plpgsql as $$
declare
  account_state text;
  account_currency_code text;
  account_currency_scale integer;
begin
  if new.account_id is null then
    return new;
  end if;

  select a.state, a.currency_code, a.currency_scale
    into account_state, account_currency_code, account_currency_scale
    from treasury.accounts a
   where a.company_id = new.company_id and a.id = new.account_id
     for share;

  if not found then
    raise exception 'treasury movement references a missing account'
      using errcode = '23514';
  end if;
  if account_state <> 'active' then
    raise exception 'treasury movement account is closed'
      using errcode = '23514';
  end if;
  if account_currency_code <> new.currency_code
     or account_currency_scale <> new.currency_scale then
    raise exception 'treasury movement account currency % does not match movement currency %',
      account_currency_code, new.currency_code
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger payments_enforce_account
  before insert on treasury.payments
  for each row execute function treasury.enforce_movement_account();

create trigger receipts_enforce_account
  before insert on treasury.receipts
  for each row execute function treasury.enforce_movement_account();

create function treasury.enforce_allocation_limits() returns trigger
language plpgsql as $$
declare
  source_amount bigint;
  source_used bigint;
  obligation_used bigint;
begin
  perform pg_advisory_xact_lock(
    hashtextextended(
      'treasury-allocation-source:' || new.company_id || ':' || new.source_kind || ':' ||
      coalesce(new.payment_id, new.receipt_id),
      0
    )
  );
  perform pg_advisory_xact_lock(
    hashtextextended(
      'treasury-allocation-obligation:' || new.company_id || ':' || new.obligation_id,
      0
    )
  );

  if new.source_kind = 'payment' then
    select amount_minor into source_amount
      from treasury.payments
     where company_id = new.company_id and id = new.payment_id;
    select coalesce(sum(a.amount_minor), 0)::bigint into source_used
      from treasury.allocations a
     where a.company_id = new.company_id
       and a.source_kind = 'payment'
       and a.payment_id = new.payment_id
       and a.id <> new.id
       and a.idempotency_key <> new.idempotency_key
       and not exists (
         select 1 from treasury.cancellations c
          where c.company_id = new.company_id
            and (
              (c.target_kind = 'allocation' and c.target_id = a.id)
              or (c.target_kind = 'payment' and c.target_id = a.payment_id)
              or (c.target_kind = 'receipt' and c.target_id = a.receipt_id)
            )
       );
  else
    select amount_minor into source_amount
      from treasury.receipts
     where company_id = new.company_id and id = new.receipt_id;
    select coalesce(sum(a.amount_minor), 0)::bigint into source_used
      from treasury.allocations a
     where a.company_id = new.company_id
       and a.source_kind = 'receipt'
       and a.receipt_id = new.receipt_id
       and a.id <> new.id
       and a.idempotency_key <> new.idempotency_key
       and not exists (
         select 1 from treasury.cancellations c
          where c.company_id = new.company_id
            and (
              (c.target_kind = 'allocation' and c.target_id = a.id)
              or (c.target_kind = 'payment' and c.target_id = a.payment_id)
              or (c.target_kind = 'receipt' and c.target_id = a.receipt_id)
            )
       );
  end if;

  if source_amount is not null and source_used + new.amount_minor > source_amount then
    raise exception 'treasury allocation exceeds % amount', new.source_kind
      using errcode = '23514';
  end if;

  select coalesce(sum(a.applied_amount_minor), 0)::bigint into obligation_used
    from treasury.allocations a
   where a.company_id = new.company_id
     and a.obligation_id = new.obligation_id
     and a.applied_currency_code = new.applied_currency_code
     and a.applied_currency_scale = new.applied_currency_scale
     and a.id <> new.id
     and a.idempotency_key <> new.idempotency_key
     and not exists (
       select 1 from treasury.cancellations c
        where c.company_id = new.company_id
          and (
            (c.target_kind = 'allocation' and c.target_id = a.id)
            or (c.target_kind = 'payment' and c.target_id = a.payment_id)
            or (c.target_kind = 'receipt' and c.target_id = a.receipt_id)
          )
     );

  if obligation_used + new.applied_amount_minor > new.obligation_amount_minor then
    raise exception 'treasury allocation exceeds obligation balance'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

create trigger allocations_enforce_limits
  before insert on treasury.allocations
  for each row execute function treasury.enforce_allocation_limits();

alter table treasury.accounts enable row level security;
alter table treasury.accounts force row level security;

create policy tenant_isolation on treasury.accounts
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table treasury.payments enable row level security;
alter table treasury.payments force row level security;

create policy tenant_isolation on treasury.payments
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table treasury.receipts enable row level security;
alter table treasury.receipts force row level security;

create policy tenant_isolation on treasury.receipts
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table treasury.allocations enable row level security;
alter table treasury.allocations force row level security;

create policy tenant_isolation on treasury.allocations
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table treasury.cancellations enable row level security;
alter table treasury.cancellations force row level security;

create policy tenant_isolation on treasury.cancellations
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table treasury.reconciliations enable row level security;
alter table treasury.reconciliations force row level security;

create policy tenant_isolation on treasury.reconciliations
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table treasury.idempotency_keys enable row level security;
alter table treasury.idempotency_keys force row level security;

create policy tenant_isolation on treasury.idempotency_keys
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table treasury.outbox_message enable row level security;
alter table treasury.outbox_message force row level security;

create policy tenant_isolation on treasury.outbox_message
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

create policy outbox_coordinator on treasury.outbox_message
  for all to erp_outbox_coordinator
  using (true) with check (true);

alter table treasury.outbox_delivery enable row level security;
alter table treasury.outbox_delivery force row level security;

create policy tenant_isolation on treasury.outbox_delivery
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

create policy outbox_coordinator on treasury.outbox_delivery
  for all to erp_outbox_coordinator
  using (true) with check (true);

grant usage on schema treasury to erp_outbox_coordinator;
grant select, insert, update on table treasury.outbox_message, treasury.outbox_delivery
  to erp_outbox_coordinator;
