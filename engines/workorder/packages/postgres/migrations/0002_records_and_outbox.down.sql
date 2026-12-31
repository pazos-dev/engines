-- Revierte 0002 (solo desarrollo y tests): pierde autorizaciones, ejecuciones, hechos y outbox. El
-- rol erp_outbox_coordinator es del cluster y lo comparten otros motores, asi que no se borra.
drop table workorder.outbox_delivery;
drop table workorder.outbox_message;
drop table workorder.material_facts;
drop table workorder.executions;
drop table workorder.authorizations;
revoke usage on schema workorder from erp_outbox_coordinator;
