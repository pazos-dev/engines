-- 0001 down · Reversion de desarrollo: quita solo las tablas de negocio del schema valuation.
-- El schema y su libro de migraciones quedan; no se usa DROP SCHEMA (docs/migraciones.md).
drop table valuation.cost_of_sale_layer_consumptions;
drop table valuation.cost_layers;
drop table valuation.cost_of_sale_records;
drop table valuation.cost_entries;
drop table valuation.cost_adjustments;
drop table valuation.closed_periods;
drop table valuation.weighted_average_states;
drop table valuation.method_configs;
drop table valuation.settings;
