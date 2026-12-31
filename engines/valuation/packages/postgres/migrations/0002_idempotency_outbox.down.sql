-- 0002 down · Quita solo las tablas de idempotencia/outbox y el usage del coordinador.
-- No elimina el schema, el rol ni las tablas de negocio de 0001.
drop table valuation.outbox_delivery;
drop table valuation.outbox_message;
drop table valuation.idempotency_keys;

revoke usage on schema valuation from erp_outbox_coordinator;
