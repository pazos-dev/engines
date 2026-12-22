-- 0010 · Reversion de desarrollo: elimina mapeo contable y trabajos contables con sus lineas.
-- Tambien retira los mensajes de outbox de posting-requested generados por emision o backfill.

drop trigger if exists posting_job_lines_balanced on billing.posting_job_lines;
drop trigger if exists posting_job_lines_immutable on billing.posting_job_lines;
drop trigger if exists posting_jobs_guard_mutation on billing.posting_jobs;
drop function if exists billing.assert_posting_job_balanced();
drop function if exists billing.reject_posting_job_line_mutation();
drop function if exists billing.guard_posting_job_mutation();

drop table if exists billing.posting_job_lines;
drop table if exists billing.posting_jobs;
drop table if exists billing.accounting_mapping_accounts;
drop table if exists billing.accounting_mapping;

alter table billing.outbox_message no force row level security;
alter table billing.outbox_delivery no force row level security;
delete from billing.outbox_delivery
 where producer = 'billing'
   and message_id in (
     select id from billing.outbox_message
      where producer = 'billing' and topic = 'billing.posting-requested'
   );
delete from billing.outbox_message
 where producer = 'billing' and topic = 'billing.posting-requested';
alter table billing.outbox_delivery force row level security;
alter table billing.outbox_message force row level security;
