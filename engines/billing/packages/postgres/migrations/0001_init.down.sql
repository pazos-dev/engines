-- 0001 · Reversion de desarrollo: elimina las tablas del schema billing; schema, libro y rol quedan.
drop table billing.inbox_message;
drop table billing.outbox_delivery;
drop table billing.outbox_message;
drop table billing.idempotency_keys;

revoke usage on schema billing from erp_outbox_coordinator;
