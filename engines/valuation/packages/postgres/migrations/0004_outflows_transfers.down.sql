-- 0004 down · Quita las tablas de salidas no-venta/transferencias y restaura la FK de capas.
drop table valuation.cost_transfer_consumptions;
drop table valuation.cost_transfer_records;
drop table valuation.cost_outflow_consumptions;
drop table valuation.cost_outflow_records;

alter table valuation.cost_layers
  add constraint cost_layers_entry_fk foreign key (company_id, entry_id, article_id, warehouse_id)
    references valuation.cost_entries (company_id, id, article_id, warehouse_id);
