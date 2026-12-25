-- 0005 down · Quita tablas/funcion/indices del ciclo de vida sin tocar grants ni el schema.
drop index if exists warranty.grants_physical_references_idx;
drop index if exists warranty.grants_ends_at_idx;
drop index if exists warranty.grants_starts_at_idx;
drop table warranty.grant_cancellations;
drop table warranty.grant_date_corrections;
drop table warranty.grant_activations;
drop function warranty.reject_grant_lifecycle_mutation();
