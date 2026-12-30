-- 0002 · Saldo derivado (DT5): funcion SQL con la regla del core y vista por obligacion sobre las
-- fotos persistidas en imputaciones. No se crea tabla de saldo: el saldo siempre se calcula.
--
-- La funcion recibe monto de obligacion y notas (Billing es dueno de las notas); la vista usa la
-- foto de obligacion mas reciente y descuenta solo imputaciones activas (no anuladas).

create function treasury.derived_balance_minor(
  p_company_id text,
  p_obligation_id text,
  p_obligation_amount_minor bigint,
  p_note_amounts_minor bigint[] default array[]::bigint[]
) returns bigint
language plpgsql stable as $$
declare
  note_total numeric;
  allocated numeric;
  balance numeric;
begin
  if p_obligation_amount_minor is null or p_obligation_amount_minor < 0 then
    raise exception 'derived balance obligation amount must be non-negative' using errcode = '23514';
  end if;

  select coalesce(sum(value), 0) into note_total
    from unnest(coalesce(p_note_amounts_minor, array[]::bigint[])) as value;
  if exists (
    select 1 from unnest(coalesce(p_note_amounts_minor, array[]::bigint[])) as value
     where value is null or value < 0
  ) then
    raise exception 'derived balance notes must be non-negative' using errcode = '23514';
  end if;

  select coalesce(sum(a.applied_amount_minor), 0) into allocated
    from treasury.allocations a
   where a.company_id = p_company_id
     and a.obligation_id = p_obligation_id
     and not exists (
       select 1 from treasury.cancellations c
        where c.company_id = a.company_id
          and (
            (c.target_kind = 'allocation' and c.target_id = a.id)
            or (c.target_kind = 'payment' and c.target_id = a.payment_id)
            or (c.target_kind = 'receipt' and c.target_id = a.receipt_id)
          )
     );

  balance := p_obligation_amount_minor - note_total - allocated;
  if balance < 0 then
    raise exception 'derived balance would be negative' using errcode = '23514';
  end if;
  return balance::bigint;
end;
$$;

create view treasury.derived_balances
with (security_invoker = true) as
with latest_snapshot as (
  select distinct on (a.company_id, a.obligation_id)
    a.company_id,
    a.obligation_id,
    a.obligation_direction,
    a.obligation_amount_minor,
    a.obligation_currency_code,
    a.obligation_currency_scale
  from treasury.allocations a
  order by a.company_id, a.obligation_id, a.created_at desc, a.id desc
),
active_allocations as (
  select
    a.company_id,
    a.obligation_id,
    a.applied_currency_code,
    a.applied_currency_scale,
    sum(a.applied_amount_minor) as allocated_minor
  from treasury.allocations a
  where not exists (
    select 1 from treasury.cancellations c
     where c.company_id = a.company_id
       and (
         (c.target_kind = 'allocation' and c.target_id = a.id)
         or (c.target_kind = 'payment' and c.target_id = a.payment_id)
         or (c.target_kind = 'receipt' and c.target_id = a.receipt_id)
       )
  )
  group by a.company_id, a.obligation_id, a.applied_currency_code, a.applied_currency_scale
)
select
  s.company_id,
  s.obligation_id,
  s.obligation_direction as direction,
  s.obligation_amount_minor,
  0::bigint as notes_minor,
  coalesce(x.allocated_minor, 0)::bigint as allocated_minor,
  (
    s.obligation_amount_minor - 0 - coalesce(x.allocated_minor, 0)
  )::bigint as balance_minor,
  s.obligation_currency_code as currency_code,
  s.obligation_currency_scale as currency_scale
from latest_snapshot s
left join active_allocations x
  on x.company_id = s.company_id
 and x.obligation_id = s.obligation_id
 and x.applied_currency_code = s.obligation_currency_code
 and x.applied_currency_scale = s.obligation_currency_scale;

