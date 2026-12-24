-- 0005 · Reversion de desarrollo: elimina consumo, fuentes, lineas, facturas y series.
drop table billing.source_line_usage;
drop table billing.invoice_line_sources;
drop table billing.invoice_lines;
drop table billing.invoices;
drop table billing.document_series;
