-- 0003 · Identidad durable del origen en valuation.cost_adjustments.
--
-- Un ajuste se identifica por su origen opaco ademas de su id: un reintento tras purgar la clave
-- idempotente no debe crear un segundo ajuste. Las filas existentes se backfillean con
-- source_kind = 'manual' y source_reference_id = id del ajuste.
--
-- El backfill corre con RLS deshabilitada de forma transaccional porque el rol owner de migraciones
-- tambien esta sujeto a FORCE RLS y las filas existentes pertenecen a varias empresas; al final de
-- la misma transaccion se vuelve a habilitar y forzar la politica.
alter table valuation.cost_adjustments
  add column source_kind text,
  add column source_reference_id text;

alter table valuation.cost_adjustments disable row level security;

update valuation.cost_adjustments
   set source_kind = 'manual',
       source_reference_id = id
 where source_kind is null or source_reference_id is null;

alter table valuation.cost_adjustments enable row level security;
alter table valuation.cost_adjustments force row level security;

alter table valuation.cost_adjustments
  alter column source_kind set not null,
  alter column source_reference_id set not null,
  add constraint cost_adjustments_source_kind_check
    check (source_kind in ('purchase', 'movement', 'manual')),
  add constraint cost_adjustments_source_text_check check (btrim(source_reference_id) <> ''),
  add constraint cost_adjustments_source_key
    unique (company_id, source_kind, source_reference_id);
