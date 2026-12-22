-- 0011 · Reversion de desarrollo: retira operaciones/configuracion fiscal y restaura triggers.
-- Vuelve a bloquear toda mutacion de facturas y notas emitidas y limpia el outbox fiscal.

drop trigger if exists fiscal_operations_guard_mutation on billing.fiscal_operations;
drop function if exists billing.guard_fiscal_operation_mutation();

drop table if exists billing.fiscal_operations;
drop table if exists billing.fiscal_settings;

create or replace function billing.guard_invoice_immutability() returns trigger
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

create or replace function billing.reject_note_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'note % is immutable', old.id using errcode = '23514';
end;
$$;

alter table billing.outbox_message no force row level security;
alter table billing.outbox_delivery no force row level security;
delete from billing.outbox_delivery
 where producer = 'billing'
   and message_id in (
     select id from billing.outbox_message
      where producer = 'billing' and topic = 'billing.fiscal-authorization-requested'
   );
delete from billing.outbox_message
 where producer = 'billing' and topic = 'billing.fiscal-authorization-requested';
alter table billing.outbox_delivery force row level security;
alter table billing.outbox_message force row level security;
