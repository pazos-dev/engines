-- 0016 · Identidad durable de ejecucion por execution_id para parciales de una misma referencia.
--
-- La referencia opaca identifica el recurso externo (por ejemplo una orden de trabajo), pero una
-- misma orden puede confirmar varias ejecuciones parciales con igual referencia y cantidad. La
-- identidad durable del hecho es (company_id, id) -el execution_id- mas la clave idempotente del
-- comando; se quita la unicidad de la referencia y se conserva un indice no unico para lectura.
alter table warranty.claim_executions
  drop constraint claim_executions_reference_key;

create index claim_executions_reference_idx
  on warranty.claim_executions (
    company_id,
    reference_source,
    reference_resource_type,
    reference_resource_id
  );
