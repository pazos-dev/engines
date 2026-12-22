-- 0006 · Reversion de desarrollo: elimina obligaciones, triggers, numero y fechas de emision.
-- Requiere que no existan facturas emitidas (el check de status vuelve a aceptar solo draft).

drop trigger if exists payment_obligations_immutable on billing.payment_obligations;
drop function if exists billing.reject_payment_obligation_mutation();
drop table if exists billing.payment_obligations;

drop trigger if exists invoice_lines_guard_issued on billing.invoice_lines;
drop trigger if exists invoice_line_sources_guard_issued on billing.invoice_line_sources;
drop function if exists billing.guard_issued_invoice_children();

drop trigger if exists invoices_guard_immutability on billing.invoices;
drop function if exists billing.guard_invoice_immutability();

drop index if exists billing.invoices_series_number_unique;

alter table billing.invoices drop constraint if exists invoices_issue_state_check;
alter table billing.invoices drop constraint if exists invoices_number_check;
alter table billing.invoices drop constraint invoices_status_check;
alter table billing.invoices add constraint invoices_status_check check (status in ('draft'));

alter table billing.invoices drop column accounting_date;
alter table billing.invoices drop column issued_at;
alter table billing.invoices drop column number;
