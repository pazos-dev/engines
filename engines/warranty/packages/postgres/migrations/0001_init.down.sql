-- 0001 · Reversion de desarrollo: elimina tablas, triggers y funciones del schema warranty.
-- El schema y su libro de migraciones quedan; no se usa DROP SCHEMA (docs/migraciones.md).
drop table warranty.policy_snapshots;
drop table warranty.policy_assignments;
drop table warranty.policies;
drop function warranty.reject_policy_snapshot_mutation();
drop function warranty.enforce_policy_version();
