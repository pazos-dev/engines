-- 0012 down · Revierte unidades y soporte de entrega de servicios (uso en desarrollo/tests).

alter table billing.return_lines drop constraint return_lines_unit_ids_check;
alter table billing.return_lines drop column unit_ids;

alter table billing.goods_receipt_lines drop constraint goods_receipt_lines_unit_ids_check;
alter table billing.goods_receipt_lines drop column unit_ids;

alter table billing.delivery_lines drop constraint delivery_lines_unit_ids_check;
alter table billing.delivery_lines drop constraint delivery_lines_kind_warehouse_check;
alter table billing.delivery_lines drop constraint delivery_lines_kind_check;
alter table billing.delivery_lines drop column unit_ids;
alter table billing.delivery_lines drop column line_kind;
alter table billing.delivery_lines alter column warehouse_id set not null;

drop function billing.warranty_unit_ids_valid(jsonb);
