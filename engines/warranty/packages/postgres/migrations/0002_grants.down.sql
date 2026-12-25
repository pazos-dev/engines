-- 0002 · Reversion de desarrollo: elimina grants, evidencia e idempotencia del schema warranty.
-- El schema y las tablas de politicas de 0001 quedan; no se usa DROP SCHEMA (docs/migraciones.md).
drop table warranty.grant_evidence;
drop table warranty.grants;
drop table warranty.idempotency_keys;
drop function warranty.enforce_grant_evidence_history();
drop function warranty.reject_grant_mutation();
