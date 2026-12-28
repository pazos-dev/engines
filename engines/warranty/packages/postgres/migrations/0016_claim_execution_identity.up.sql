-- 0016 · Identidad durable de ejecucion por execution_id para parciales de una misma referencia.
--
-- La referencia opaca identifica el recurso externo (por ejemplo una orden de trabajo), pero una
-- misma orden puede confirmar varias ejecuciones parciales con igual referencia y cantidad. Solo
-- las referencias de reparacion (work-order) pueden repetirse; refund-confirmation y evidence
-- siguen siendo de uso unico por empresa. Se reemplaza la unicidad total por un indice unico
-- parcial y se conserva un indice no unico de lectura.
alter table warranty.claim_executions
  drop constraint claim_executions_reference_key;

create unique index claim_executions_reference_single_use_key
  on warranty.claim_executions (
    company_id, reference_source, reference_resource_type, reference_resource_id
  )
  where kind <> 'repair';

create index claim_executions_reference_idx
  on warranty.claim_executions (
    company_id, reference_source, reference_resource_type, reference_resource_id
  );
