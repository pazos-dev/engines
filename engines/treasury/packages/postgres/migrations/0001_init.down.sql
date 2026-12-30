-- 0001 down · Reversion de desarrollo: elimina tablas, triggers y funciones de Treasury; el schema,
-- el libro y el rol compartido quedan. No se usa DROP SCHEMA.
revoke select, insert, update on table treasury.outbox_delivery, treasury.outbox_message
  from erp_outbox_coordinator;
revoke usage on schema treasury from erp_outbox_coordinator;

drop table treasury.outbox_delivery;
drop table treasury.outbox_message;
drop table treasury.idempotency_keys;
drop table treasury.reconciliations;
drop table treasury.cancellations;
drop table treasury.allocations;
drop table treasury.receipts;
drop table treasury.payments;
drop table treasury.accounts;

drop function treasury.enforce_allocation_limits();
drop function treasury.enforce_movement_account();
drop function treasury.reject_row_mutation();
