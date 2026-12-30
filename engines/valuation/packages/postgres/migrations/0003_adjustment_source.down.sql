-- 0003 down · Quita la identidad durable del origen de valuation.cost_adjustments.
alter table valuation.cost_adjustments
  drop constraint if exists cost_adjustments_source_key,
  drop constraint if exists cost_adjustments_source_text_check,
  drop constraint if exists cost_adjustments_source_kind_check,
  drop column if exists source_reference_id,
  drop column if exists source_kind;
