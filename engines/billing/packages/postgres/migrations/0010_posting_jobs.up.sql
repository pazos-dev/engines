-- 0010 · Trabajos contables durables, lineas congeladas y mapeo contable por empresa.
--
-- accounting_mapping/accounting_mapping_accounts guardan libro, diario y cuentas opacas por rol;
-- posting_jobs conserva un hecho economico por comprobante con snapshot congelado y estado
-- pending/posted/failed; posting_job_lines guarda las lineas balanceadas. Los triggers impiden
-- mutar jobs posted o lineas, validan transiciones y verifican el balance al commit. La migracion
-- hace backfill de facturas y notas ya emitidas (job pending + outbox attempt 1) y todas las
-- tablas llevan company_id, PK/unique/FK compuestas, checks y RLS ENABLE + FORCE.

create table billing.accounting_mapping (
  company_id text not null,
  ledger_id text not null,
  journal_id text not null,
  updated_at timestamptz not null default now(),
  primary key (company_id),
  constraint accounting_mapping_text_check check (
    length(btrim(ledger_id)) > 0 and length(btrim(journal_id)) > 0
  )
);

create table billing.accounting_mapping_accounts (
  company_id text not null,
  role text not null,
  account_id text not null,
  primary key (company_id, role),
  constraint accounting_mapping_accounts_mapping_fk
    foreign key (company_id) references billing.accounting_mapping (company_id) on delete cascade,
  constraint accounting_mapping_accounts_role_check check (
    role in (
      'accounts-receivable',
      'sales-revenue',
      'output-tax',
      'accounts-payable',
      'purchase-cost',
      'input-tax'
    )
  ),
  constraint accounting_mapping_accounts_text_check check (length(btrim(account_id)) > 0)
);

create table billing.posting_jobs (
  company_id text not null,
  fact_id text not null,
  document_id text not null,
  document_kind text not null,
  status text not null default 'pending',
  attempts integer not null default 0,
  last_error text,
  entry_id text,
  accounting_date date not null,
  currency_code text not null,
  currency_scale integer not null,
  rates jsonb not null default '[]'::jsonb,
  description text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, fact_id),
  constraint posting_jobs_document_unique unique (company_id, document_kind, document_id),
  constraint posting_jobs_fact_identity_check check (
    fact_id = document_kind || ':' || document_id
  ),
  constraint posting_jobs_document_kind_check check (
    document_kind in (
      'sale-invoice',
      'purchase-invoice',
      'sale-credit-note',
      'sale-debit-note',
      'purchase-credit-note',
      'purchase-debit-note'
    )
  ),
  constraint posting_jobs_status_check check (status in ('pending', 'posted', 'failed')),
  constraint posting_jobs_attempts_non_negative check (attempts >= 0),
  constraint posting_jobs_state_check check (
    (status = 'posted' and entry_id is not null and length(btrim(entry_id)) > 0)
    or (status in ('pending', 'failed') and entry_id is null)
  ),
  constraint posting_jobs_failed_check check (
    status <> 'failed'
    or (
      last_error is not null
      and length(btrim(last_error)) > 0
      and attempts >= 1
    )
  ),
  constraint posting_jobs_currency_scale_check check (currency_scale >= 0),
  constraint posting_jobs_rates_check check (jsonb_typeof(rates) = 'array'),
  constraint posting_jobs_text_check check (
    length(btrim(fact_id)) > 0
    and length(btrim(document_id)) > 0
    and length(btrim(currency_code)) > 0
    and length(btrim(description)) > 0
  )
);

create index posting_jobs_list_idx on billing.posting_jobs (company_id, fact_id);
create index posting_jobs_status_idx on billing.posting_jobs (company_id, status, fact_id);
create index posting_jobs_document_idx
  on billing.posting_jobs (company_id, document_kind, document_id);

create table billing.posting_job_lines (
  company_id text not null,
  fact_id text not null,
  position integer not null,
  role text not null,
  side text not null,
  amount_minor bigint not null,
  description text,
  primary key (company_id, fact_id, position),
  constraint posting_job_lines_job_fk foreign key (company_id, fact_id)
    references billing.posting_jobs (company_id, fact_id),
  constraint posting_job_lines_position_non_negative check (position >= 0),
  constraint posting_job_lines_role_check check (
    role in (
      'accounts-receivable',
      'sales-revenue',
      'output-tax',
      'accounts-payable',
      'purchase-cost',
      'input-tax'
    )
  ),
  constraint posting_job_lines_side_check check (side in ('debit', 'credit')),
  constraint posting_job_lines_amount_positive check (amount_minor > 0),
  constraint posting_job_lines_description_check check (
    description is null or length(btrim(description)) > 0
  )
);

create function billing.guard_posting_job_mutation() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'posting job % is durable and cannot be deleted', old.fact_id
      using errcode = '23514';
  end if;
  if old.status = 'posted' then
    raise exception 'posting job % is already posted and immutable', old.fact_id
      using errcode = '23514';
  end if;
  if new.fact_id is distinct from old.fact_id
    or new.document_id is distinct from old.document_id
    or new.document_kind is distinct from old.document_kind
    or new.accounting_date is distinct from old.accounting_date
    or new.currency_code is distinct from old.currency_code
    or new.currency_scale is distinct from old.currency_scale
    or new.rates is distinct from old.rates
    or new.description is distinct from old.description
  then
    raise exception 'posting job % frozen snapshot cannot change', old.fact_id
      using errcode = '23514';
  end if;
  if old.status = 'pending' and new.status not in ('posted', 'failed') then
    raise exception 'posting job % cannot transition from % to %', old.fact_id, old.status, new.status
      using errcode = '23514';
  end if;
  if old.status = 'failed' and new.status <> 'pending' then
    raise exception 'posting job % cannot transition from % to %', old.fact_id, old.status, new.status
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger posting_jobs_guard_mutation
  before update or delete on billing.posting_jobs
  for each row execute function billing.guard_posting_job_mutation();

create function billing.reject_posting_job_line_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'posting job % lines are immutable', old.fact_id using errcode = '23514';
end;
$$;

create trigger posting_job_lines_immutable
  before update or delete on billing.posting_job_lines
  for each row execute function billing.reject_posting_job_line_mutation();

create function billing.assert_posting_job_balanced() returns trigger
language plpgsql as $$
declare
  v_company text;
  v_fact text;
  v_debit bigint;
  v_credit bigint;
  v_count integer;
begin
  if tg_op = 'DELETE' then
    v_company := old.company_id;
    v_fact := old.fact_id;
  else
    v_company := new.company_id;
    v_fact := new.fact_id;
  end if;
  select coalesce(sum(case when side = 'debit' then amount_minor else 0 end), 0),
         coalesce(sum(case when side = 'credit' then amount_minor else 0 end), 0),
         count(*)
    into v_debit, v_credit, v_count
    from billing.posting_job_lines
   where company_id = v_company and fact_id = v_fact;
  if v_count > 0 and v_debit <> v_credit then
    raise exception 'posting job % lines do not balance', v_fact using errcode = '23514';
  end if;
  return null;
end;
$$;

-- El backfill corre como owner de las migraciones y necesita ver todos los tenants.
alter table billing.invoices no force row level security;
alter table billing.invoice_lines no force row level security;
alter table billing.invoice_line_sources no force row level security;
alter table billing.notes no force row level security;
alter table billing.note_lines no force row level security;
alter table billing.outbox_message no force row level security;

do $$
declare
  r record;
  t record;
  rate_record record;
  v_kind text;
  v_fact text;
  v_description text;
  v_net bigint;
  v_tax_total bigint;
  v_total bigint;
  v_recoverable bigint;
  v_cost bigint;
  v_rates jsonb;
  v_lines jsonb;
  v_pos integer;
begin
  for r in
    select * from billing.invoices where status = 'issued' order by company_id asc, id asc
  loop
    v_kind := case when r.direction = 'sale' then 'sale-invoice' else 'purchase-invoice' end;
    v_description := case
      when r.direction = 'sale' then 'Sale invoice ' || r.id
      else 'Purchase invoice ' || r.id
    end;
    v_fact := v_kind || ':' || r.id;
    select coalesce(sum((s.allocation -> 'net' ->> 'minorUnits')::bigint), 0)
      into v_net
      from billing.invoice_line_sources s
     where s.company_id = r.company_id and s.invoice_id = r.id;
    select coalesce(sum((t_entry -> 'amount' ->> 'minorUnits')::bigint), 0)
      into v_tax_total
      from billing.invoice_line_sources s
      cross join lateral jsonb_array_elements(s.allocation -> 'taxes') as t_entry
     where s.company_id = r.company_id and s.invoice_id = r.id;
    v_total := v_net + v_tax_total;
    v_rates := '[]'::jsonb;
    for rate_record in
      select line_data #> '{price,conversion,exchangeRate}' as rate
        from billing.invoice_lines
       where company_id = r.company_id and invoice_id = r.id
       order by line_id asc
    loop
      if rate_record.rate is not null and not (v_rates @> jsonb_build_array(rate_record.rate)) then
        v_rates := v_rates || jsonb_build_array(rate_record.rate);
      end if;
    end loop;
    insert into billing.posting_jobs
      (company_id, fact_id, document_id, document_kind, status, attempts, accounting_date,
       currency_code, currency_scale, rates, description)
    values
      (r.company_id, v_fact, r.id, v_kind, 'pending', 0, r.accounting_date,
       r.currency_code, r.currency_scale, v_rates, v_description);
    v_pos := 0;
    if r.direction = 'sale' then
      if v_total > 0 then
        insert into billing.posting_job_lines
          (company_id, fact_id, position, role, side, amount_minor, description)
        values (r.company_id, v_fact, v_pos, 'accounts-receivable', 'debit', v_total, 'Accounts receivable');
        v_pos := v_pos + 1;
      end if;
      if v_net > 0 then
        insert into billing.posting_job_lines
          (company_id, fact_id, position, role, side, amount_minor, description)
        values (r.company_id, v_fact, v_pos, 'sales-revenue', 'credit', v_net, 'Sales revenue');
        v_pos := v_pos + 1;
      end if;
      for t in
        select t_entry ->> 'taxDefinitionId' as tax_id,
               min(t_entry ->> 'code') as code,
               min(t_entry ->> 'name') as name,
               sum((t_entry -> 'amount' ->> 'minorUnits')::bigint) as amount
          from billing.invoice_line_sources s
          cross join lateral jsonb_array_elements(s.allocation -> 'taxes') as t_entry
         where s.company_id = r.company_id and s.invoice_id = r.id
         group by t_entry ->> 'taxDefinitionId'
         order by tax_id asc
      loop
        if t.amount > 0 then
          insert into billing.posting_job_lines
            (company_id, fact_id, position, role, side, amount_minor, description)
          values (r.company_id, v_fact, v_pos, 'output-tax', 'credit', t.amount, t.code || ' ' || t.name);
          v_pos := v_pos + 1;
        end if;
      end loop;
    else
      select coalesce(sum((t_entry -> 'amount' ->> 'minorUnits')::bigint), 0)
        into v_recoverable
        from billing.invoice_line_sources s
        cross join lateral jsonb_array_elements(s.allocation -> 'taxes') as t_entry
       where s.company_id = r.company_id and s.invoice_id = r.id
         and t_entry ->> 'purchaseTreatment' = 'credit';
      v_cost := v_total - v_recoverable;
      if v_cost > 0 then
        insert into billing.posting_job_lines
          (company_id, fact_id, position, role, side, amount_minor, description)
        values (r.company_id, v_fact, v_pos, 'purchase-cost', 'debit', v_cost, 'Purchase cost');
        v_pos := v_pos + 1;
      end if;
      for t in
        select t_entry ->> 'taxDefinitionId' as tax_id,
               min(t_entry ->> 'code') as code,
               min(t_entry ->> 'name') as name,
               sum((t_entry -> 'amount' ->> 'minorUnits')::bigint) as amount
          from billing.invoice_line_sources s
          cross join lateral jsonb_array_elements(s.allocation -> 'taxes') as t_entry
         where s.company_id = r.company_id and s.invoice_id = r.id
           and t_entry ->> 'purchaseTreatment' = 'credit'
         group by t_entry ->> 'taxDefinitionId'
         order by tax_id asc
      loop
        if t.amount > 0 then
          insert into billing.posting_job_lines
            (company_id, fact_id, position, role, side, amount_minor, description)
          values (r.company_id, v_fact, v_pos, 'input-tax', 'debit', t.amount, t.code || ' ' || t.name);
          v_pos := v_pos + 1;
        end if;
      end loop;
      if v_total > 0 then
        insert into billing.posting_job_lines
          (company_id, fact_id, position, role, side, amount_minor, description)
        values (r.company_id, v_fact, v_pos, 'accounts-payable', 'credit', v_total, 'Accounts payable');
        v_pos := v_pos + 1;
      end if;
    end if;
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'role', l.role,
          'side', l.side,
          'amount', jsonb_build_object(
            'minorUnits', l.amount_minor::text,
            'currency', jsonb_build_object('code', r.currency_code, 'scale', r.currency_scale)
          ),
          'description', l.description
        ) order by l.position
      ), '[]'::jsonb)
      into v_lines
      from billing.posting_job_lines l
     where l.company_id = r.company_id and l.fact_id = v_fact;
    insert into billing.outbox_message
      (company_id, producer, id, topic, aggregate_id, payload, idempotency_key, status)
    values (
      r.company_id, 'billing', 'posting-requested:' || v_fact || ':attempt:1',
      'billing.posting-requested', v_fact,
      jsonb_build_object(
        'payloadVersion', 1,
        'factId', v_fact,
        'documentId', r.id,
        'documentKind', v_kind,
        'entryId', v_fact,
        'accountingIdempotencyKey', 'posting:' || v_fact,
        'attempt', 1,
        'status', 'pending',
        'accountingDate', r.accounting_date::text,
        'currency', jsonb_build_object('code', r.currency_code, 'scale', r.currency_scale),
        'description', v_description,
        'rates', v_rates,
        'lines', v_lines
      ),
      'posting:' || v_fact || ':attempt:1',
      'pending'
    );
  end loop;

  for r in
    select * from billing.notes order by company_id asc, id asc
  loop
    v_kind := r.direction || '-' || case when r.kind = 'credit' then 'credit-note' else 'debit-note' end;
    v_description := case
      when r.direction = 'sale' and r.kind = 'credit' then 'Sale credit note ' || r.id
      when r.direction = 'sale' and r.kind = 'debit' then 'Sale debit note ' || r.id
      when r.direction = 'purchase' and r.kind = 'credit' then 'Purchase credit note ' || r.id
      else 'Purchase debit note ' || r.id
    end;
    v_fact := v_kind || ':' || r.id;
    v_net := r.net_minor;
    v_tax_total := r.taxes_minor;
    v_total := r.total_minor;
    v_rates := '[]'::jsonb;
    for rate_record in
      select snapshot #> '{price,conversion,exchangeRate}' as rate
        from billing.note_lines
       where company_id = r.company_id and note_id = r.id
       order by invoice_line_id asc
    loop
      if rate_record.rate is not null and not (v_rates @> jsonb_build_array(rate_record.rate)) then
        v_rates := v_rates || jsonb_build_array(rate_record.rate);
      end if;
    end loop;
    insert into billing.posting_jobs
      (company_id, fact_id, document_id, document_kind, status, attempts, accounting_date,
       currency_code, currency_scale, rates, description)
    values
      (r.company_id, v_fact, r.id, v_kind, 'pending', 0, r.accounting_date,
       r.currency_code, r.currency_scale, v_rates, v_description);
    v_pos := 0;
    if r.direction = 'sale' and r.kind = 'credit' then
      if v_net > 0 then
        insert into billing.posting_job_lines
          (company_id, fact_id, position, role, side, amount_minor, description)
        values (r.company_id, v_fact, v_pos, 'sales-revenue', 'debit', v_net, 'Sales revenue');
        v_pos := v_pos + 1;
      end if;
      for t in
        select t_entry ->> 'taxDefinitionId' as tax_id,
               min(t_entry ->> 'code') as code,
               min(t_entry ->> 'name') as name,
               sum((t_entry -> 'amount' ->> 'minorUnits')::bigint) as amount
          from billing.note_lines nl
          cross join lateral jsonb_array_elements(nl.taxes) as t_entry
         where nl.company_id = r.company_id and nl.note_id = r.id
         group by t_entry ->> 'taxDefinitionId'
         order by tax_id asc
      loop
        if t.amount > 0 then
          insert into billing.posting_job_lines
            (company_id, fact_id, position, role, side, amount_minor, description)
          values (r.company_id, v_fact, v_pos, 'output-tax', 'debit', t.amount, t.code || ' ' || t.name);
          v_pos := v_pos + 1;
        end if;
      end loop;
      if v_total > 0 then
        insert into billing.posting_job_lines
          (company_id, fact_id, position, role, side, amount_minor, description)
        values (r.company_id, v_fact, v_pos, 'accounts-receivable', 'credit', v_total, 'Accounts receivable');
        v_pos := v_pos + 1;
      end if;
    elsif r.direction = 'sale' then
      if v_total > 0 then
        insert into billing.posting_job_lines
          (company_id, fact_id, position, role, side, amount_minor, description)
        values (r.company_id, v_fact, v_pos, 'accounts-receivable', 'debit', v_total, 'Accounts receivable');
        v_pos := v_pos + 1;
      end if;
      if v_net > 0 then
        insert into billing.posting_job_lines
          (company_id, fact_id, position, role, side, amount_minor, description)
        values (r.company_id, v_fact, v_pos, 'sales-revenue', 'credit', v_net, 'Sales revenue');
        v_pos := v_pos + 1;
      end if;
      for t in
        select t_entry ->> 'taxDefinitionId' as tax_id,
               min(t_entry ->> 'code') as code,
               min(t_entry ->> 'name') as name,
               sum((t_entry -> 'amount' ->> 'minorUnits')::bigint) as amount
          from billing.note_lines nl
          cross join lateral jsonb_array_elements(nl.taxes) as t_entry
         where nl.company_id = r.company_id and nl.note_id = r.id
         group by t_entry ->> 'taxDefinitionId'
         order by tax_id asc
      loop
        if t.amount > 0 then
          insert into billing.posting_job_lines
            (company_id, fact_id, position, role, side, amount_minor, description)
          values (r.company_id, v_fact, v_pos, 'output-tax', 'credit', t.amount, t.code || ' ' || t.name);
          v_pos := v_pos + 1;
        end if;
      end loop;
    else
      select coalesce(sum((t_entry -> 'amount' ->> 'minorUnits')::bigint), 0)
        into v_recoverable
        from billing.note_lines nl
        cross join lateral jsonb_array_elements(nl.taxes) as t_entry
       where nl.company_id = r.company_id and nl.note_id = r.id
         and t_entry ->> 'purchaseTreatment' = 'credit';
      v_cost := v_total - v_recoverable;
      if r.kind = 'credit' then
        if v_total > 0 then
          insert into billing.posting_job_lines
            (company_id, fact_id, position, role, side, amount_minor, description)
          values (r.company_id, v_fact, v_pos, 'accounts-payable', 'debit', v_total, 'Accounts payable');
          v_pos := v_pos + 1;
        end if;
        if v_cost > 0 then
          insert into billing.posting_job_lines
            (company_id, fact_id, position, role, side, amount_minor, description)
          values (r.company_id, v_fact, v_pos, 'purchase-cost', 'credit', v_cost, 'Purchase cost');
          v_pos := v_pos + 1;
        end if;
        for t in
          select t_entry ->> 'taxDefinitionId' as tax_id,
                 min(t_entry ->> 'code') as code,
                 min(t_entry ->> 'name') as name,
                 sum((t_entry -> 'amount' ->> 'minorUnits')::bigint) as amount
            from billing.note_lines nl
            cross join lateral jsonb_array_elements(nl.taxes) as t_entry
           where nl.company_id = r.company_id and nl.note_id = r.id
             and t_entry ->> 'purchaseTreatment' = 'credit'
           group by t_entry ->> 'taxDefinitionId'
           order by tax_id asc
        loop
          if t.amount > 0 then
            insert into billing.posting_job_lines
              (company_id, fact_id, position, role, side, amount_minor, description)
            values (r.company_id, v_fact, v_pos, 'input-tax', 'credit', t.amount, t.code || ' ' || t.name);
            v_pos := v_pos + 1;
          end if;
        end loop;
      else
        if v_cost > 0 then
          insert into billing.posting_job_lines
            (company_id, fact_id, position, role, side, amount_minor, description)
          values (r.company_id, v_fact, v_pos, 'purchase-cost', 'debit', v_cost, 'Purchase cost');
          v_pos := v_pos + 1;
        end if;
        for t in
          select t_entry ->> 'taxDefinitionId' as tax_id,
                 min(t_entry ->> 'code') as code,
                 min(t_entry ->> 'name') as name,
                 sum((t_entry -> 'amount' ->> 'minorUnits')::bigint) as amount
            from billing.note_lines nl
            cross join lateral jsonb_array_elements(nl.taxes) as t_entry
           where nl.company_id = r.company_id and nl.note_id = r.id
             and t_entry ->> 'purchaseTreatment' = 'credit'
           group by t_entry ->> 'taxDefinitionId'
           order by tax_id asc
        loop
          if t.amount > 0 then
            insert into billing.posting_job_lines
              (company_id, fact_id, position, role, side, amount_minor, description)
            values (r.company_id, v_fact, v_pos, 'input-tax', 'debit', t.amount, t.code || ' ' || t.name);
            v_pos := v_pos + 1;
          end if;
        end loop;
        if v_total > 0 then
          insert into billing.posting_job_lines
            (company_id, fact_id, position, role, side, amount_minor, description)
          values (r.company_id, v_fact, v_pos, 'accounts-payable', 'credit', v_total, 'Accounts payable');
          v_pos := v_pos + 1;
        end if;
      end if;
    end if;
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'role', l.role,
          'side', l.side,
          'amount', jsonb_build_object(
            'minorUnits', l.amount_minor::text,
            'currency', jsonb_build_object('code', r.currency_code, 'scale', r.currency_scale)
          ),
          'description', l.description
        ) order by l.position
      ), '[]'::jsonb)
      into v_lines
      from billing.posting_job_lines l
     where l.company_id = r.company_id and l.fact_id = v_fact;
    insert into billing.outbox_message
      (company_id, producer, id, topic, aggregate_id, payload, idempotency_key, status)
    values (
      r.company_id, 'billing', 'posting-requested:' || v_fact || ':attempt:1',
      'billing.posting-requested', v_fact,
      jsonb_build_object(
        'payloadVersion', 1,
        'factId', v_fact,
        'documentId', r.id,
        'documentKind', v_kind,
        'entryId', v_fact,
        'accountingIdempotencyKey', 'posting:' || v_fact,
        'attempt', 1,
        'status', 'pending',
        'accountingDate', r.accounting_date::text,
        'currency', jsonb_build_object('code', r.currency_code, 'scale', r.currency_scale),
        'description', v_description,
        'rates', v_rates,
        'lines', v_lines
      ),
      'posting:' || v_fact || ':attempt:1',
      'pending'
    );
  end loop;
end
$$;

alter table billing.invoices force row level security;
alter table billing.invoice_lines force row level security;
alter table billing.invoice_line_sources force row level security;
alter table billing.notes force row level security;
alter table billing.note_lines force row level security;
alter table billing.outbox_message force row level security;

alter table billing.accounting_mapping enable row level security;
alter table billing.accounting_mapping force row level security;

create policy tenant_isolation on billing.accounting_mapping
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.accounting_mapping_accounts enable row level security;
alter table billing.accounting_mapping_accounts force row level security;

create policy tenant_isolation on billing.accounting_mapping_accounts
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.posting_jobs enable row level security;
alter table billing.posting_jobs force row level security;

create policy tenant_isolation on billing.posting_jobs
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table billing.posting_job_lines enable row level security;
alter table billing.posting_job_lines force row level security;

create policy tenant_isolation on billing.posting_job_lines
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

create constraint trigger posting_job_lines_balanced
  after insert or update or delete on billing.posting_job_lines
  deferrable initially deferred
  for each row execute function billing.assert_posting_job_balanced();
