-- 0009 · Reversion de desarrollo: elimina devoluciones, notas, acumulados de credito y su
-- extension de obligaciones/series. Requiere que no existan obligaciones de notas ni notas emitidas.

drop trigger if exists note_lines_immutable on billing.note_lines;
drop trigger if exists notes_immutable on billing.notes;
drop trigger if exists return_lines_immutable on billing.return_lines;
drop trigger if exists returns_immutable on billing.returns;
drop function if exists billing.reject_note_line_mutation();
drop function if exists billing.reject_note_mutation();
drop function if exists billing.reject_return_line_mutation();
drop function if exists billing.reject_return_mutation();

drop index if exists billing.notes_series_number_unique;

delete from billing.payment_obligations where kind in ('credit-note', 'debit-note');
alter table billing.payment_obligations drop constraint if exists payment_obligations_reference_check;
alter table billing.payment_obligations drop constraint if exists payment_obligations_note_sequence_unique;
alter table billing.payment_obligations drop constraint if exists payment_obligations_note_fk;
alter table billing.payment_obligations drop constraint payment_obligations_kind_check;
alter table billing.payment_obligations add constraint payment_obligations_kind_check check (
  kind in ('invoice')
);
alter table billing.payment_obligations drop constraint payment_obligations_id_format;
alter table billing.payment_obligations add constraint payment_obligations_id_format check (
  id = invoice_id || '#' || sequence::text
);
alter table billing.payment_obligations drop column note_id;
alter table billing.payment_obligations alter column invoice_id set not null;

drop table if exists billing.invoice_line_credit_totals;
drop table if exists billing.note_lines;
drop table if exists billing.notes;
drop table if exists billing.purchase_line_return_totals;
drop table if exists billing.sale_line_return_totals;
drop table if exists billing.return_lines;
drop table if exists billing.returns;

alter table billing.document_series drop constraint document_series_type_check;
alter table billing.document_series add constraint document_series_type_check check (
  document_type in (
    'sale-invoice',
    'sale-credit-note',
    'sale-debit-note',
    'purchase-invoice'
  )
);
