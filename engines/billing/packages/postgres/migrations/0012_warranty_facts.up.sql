-- 0012 · Hechos de garantia: unidades identificables y entrega de servicios sin stock.
--
-- delivery_lines/goods_receipt_lines/return_lines incorporan unit_ids (JSONB) con validacion de
-- arreglo no vacio, elementos unicos no vacios y cardinalidad igual a la cantidad. delivery_lines
-- agrega line_kind (product|service|manual-service) y permite warehouse_id nulo solo para servicios,
-- preservando la exigencia de almacen y lotes para productos. Se conserva RLS ENABLE + FORCE en
-- todas las tablas; los hechos aplican hacia adelante sin backfill.

create function billing.warranty_unit_ids_valid(value jsonb) returns boolean
language plpgsql immutable strict as $$
declare
  item jsonb;
  seen text[] := array[]::text[];
  text_value text;
begin
  if jsonb_typeof(value) <> 'array' then
    return false;
  end if;
  if jsonb_array_length(value) = 0 then
    return false;
  end if;
  for item in select * from jsonb_array_elements(value) loop
    if jsonb_typeof(item) <> 'string' then
      return false;
    end if;
    text_value := item #>> '{}';
    if length(btrim(text_value)) = 0 then
      return false;
    end if;
    if text_value = any(seen) then
      return false;
    end if;
    seen := array_append(seen, text_value);
  end loop;
  return true;
end;
$$;

alter table billing.delivery_lines add column line_kind text not null default 'product';
alter table billing.delivery_lines add column unit_ids jsonb;
alter table billing.delivery_lines alter column warehouse_id drop not null;

alter table billing.delivery_lines add constraint delivery_lines_kind_check check (
  line_kind in ('product', 'service', 'manual-service')
);

alter table billing.delivery_lines add constraint delivery_lines_kind_warehouse_check check (
  (
    line_kind = 'product'
    and warehouse_id is not null
    and length(btrim(warehouse_id)) > 0
  )
  or (
    line_kind in ('service', 'manual-service')
    and warehouse_id is null
    and lots is null
  )
);

alter table billing.delivery_lines add constraint delivery_lines_unit_ids_check check (
  unit_ids is null
  or (
    billing.warranty_unit_ids_valid(unit_ids)
    and jsonb_array_length(unit_ids)::numeric = quantity
  )
);

alter table billing.goods_receipt_lines add column unit_ids jsonb;

alter table billing.goods_receipt_lines add constraint goods_receipt_lines_unit_ids_check check (
  unit_ids is null
  or (
    billing.warranty_unit_ids_valid(unit_ids)
    and jsonb_array_length(unit_ids)::numeric = quantity
  )
);

alter table billing.return_lines add column unit_ids jsonb;

alter table billing.return_lines add constraint return_lines_unit_ids_check check (
  unit_ids is null
  or (
    billing.warranty_unit_ids_valid(unit_ids)
    and jsonb_array_length(unit_ids)::numeric = quantity
  )
);
