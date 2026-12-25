-- 0009 down · Quita solo las tablas de outbox y el usage del coordinador en warranty.
-- No elimina el schema, el rol ni otras tablas del motor.
drop table warranty.outbox_delivery;
drop table warranty.outbox_message;

revoke usage on schema warranty from erp_outbox_coordinator;
