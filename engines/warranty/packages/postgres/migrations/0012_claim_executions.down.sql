-- 0012 down · Quita solo ejecuciones de reclamo; conserva resoluciones, reservas, reclamos y grants.
drop table warranty.claim_executions;
drop function warranty.reject_claim_execution_mutation();
