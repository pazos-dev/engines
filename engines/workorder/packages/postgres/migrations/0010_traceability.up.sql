-- 0010 · Trazabilidad (S36). Cada `returned` y cada `rejected` (consumo que Inventory rechazo) indica el
-- consumo que revierte, y cada ejecucion la revision de alcance y la autorizacion que la cubria.
--
-- Ejecuciones anteriores: se completan desde el historial, sin usar el reloj: es la aprobacion de esa
-- linea anotada en la revision de orden mas alta anterior a la de la ejecucion. Si alguna no se puede
-- deducir (filas escritas por fuera de los comandos), la migracion se niega y no cambia nada.
--
-- Devoluciones anteriores: quedan con la referencia en null. Una podia cubrir varios consumos, asi que
-- no se reparte ni se inventa; solo las limita el consumo neto de la linea. El check NOT VALID no mira
-- esas filas y exige la referencia en toda fila nueva.
--
-- Recuperacion: si la migracion falla, el runner revierte la transaccion completa y no registra la
-- version. Ante la negativa por ejecuciones sin cobertura, corregir sus filas de historial o restaurar
-- el backup y volver a correrla.

alter table workorder.material_facts add column reverses_fact_id text;
alter table workorder.material_facts drop constraint material_facts_kind_check;
alter table workorder.material_facts add constraint material_facts_kind_check
  check (kind in ('used', 'discarded', 'returned', 'rejected'));
alter table workorder.material_facts add constraint material_facts_reversal_check
  check ((kind in ('returned', 'rejected')) = (reverses_fact_id is not null)) not valid;
alter table workorder.material_facts add constraint material_facts_reverses_fk
  foreign key (company_id, reverses_fact_id) references workorder.material_facts (company_id, id);

alter table workorder.executions add column line_revision integer check (line_revision >= 1);
alter table workorder.executions add column authorization_id text;

-- Sin FORCE el dueno ve las filas de todas las empresas; la transaccion lo restituye si algo falla.
alter table workorder.executions no force row level security;
alter table workorder.authorizations no force row level security;
alter table workorder.history no force row level security;
alter table workorder.executions disable trigger executions_append_only;

update workorder.executions e
   set (line_revision, authorization_id) = (
     select (covered ->> 'revision')::integer, a.id
       from workorder.history ran
       join workorder.history decided
         on decided.company_id = ran.company_id and decided.subject_kind = 'order'
        and decided.subject_id = ran.subject_id and decided.revision < ran.revision
       join workorder.authorizations a
         on a.company_id = decided.company_id and a.order_id = decided.subject_id
        and a.id = decided.details ->> 'authorizationId' and a.decision = 'approved'
       cross join lateral jsonb_array_elements(a.lines) covered
      where ran.company_id = e.company_id and ran.subject_kind = 'order'
        and ran.subject_id = e.order_id and ran.operation = 'record-execution'
        and ran.details ->> 'executionId' = e.id
        and covered ->> 'lineId' = e.line_id
      order by decided.revision desc
      limit 1
   );

do $$
begin
  if exists (
    select 1 from workorder.executions where line_revision is null or authorization_id is null
  ) then
    raise exception '0010_traceability no se puede aplicar: hay ejecuciones cuya autorizacion no se puede deducir del historial';
  end if;
end $$;

alter table workorder.executions alter column line_revision set not null;
alter table workorder.executions alter column authorization_id set not null;
alter table workorder.executions add constraint executions_authorization_fk
  foreign key (company_id, authorization_id) references workorder.authorizations (company_id, id);

alter table workorder.executions enable trigger executions_append_only;
alter table workorder.executions force row level security;
alter table workorder.authorizations force row level security;
alter table workorder.history force row level security;
