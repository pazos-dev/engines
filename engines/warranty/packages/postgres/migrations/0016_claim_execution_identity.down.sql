-- 0016 down · Restaura la unicidad previa de referencia sin borrar ejecuciones.
-- Si ya existen referencias repetidas validas, la restauracion falla de forma explicita en vez de
-- eliminar hechos de reclamo.
drop index warranty.claim_executions_reference_single_use_key;
drop index warranty.claim_executions_reference_idx;
alter table warranty.claim_executions
  add constraint claim_executions_reference_key unique (
    company_id,
    reference_source,
    reference_resource_type,
    reference_resource_id
  );
