-- 0003 · Reversion de desarrollo: elimina ventas, presupuestos e historial de revisiones.
drop table billing.sale_lines;
drop table billing.sales;
drop table billing.quote_revisions;
drop table billing.quote_lines;
drop table billing.quotes;
