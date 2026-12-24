-- 0008 · Reversion de desarrollo: elimina acumulados, lineas y recepciones de compra.
drop table billing.purchase_line_receipt_totals;
drop table billing.goods_receipt_lines;
drop table billing.goods_receipts;
