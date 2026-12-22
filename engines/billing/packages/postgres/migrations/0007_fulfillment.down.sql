-- 0007 · Reversion de desarrollo: elimina acumulados, lineas de entrega y entregas.
drop table billing.sale_line_delivery_totals;
drop table billing.delivery_lines;
drop table billing.deliveries;
