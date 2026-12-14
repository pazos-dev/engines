-- 001 · vuelta atras: las politicas vuelven a declarar solo `using` y el dueno vuelve a esquivarlas.
--
-- Es exactamente el estado del baseline anterior a este slice, que es lo que hace que `down 001`
-- deje una base con la que el adaptador de la version vieja sigue funcionando.

drop policy warehouse_company on warehouse;
create policy warehouse_company on warehouse using (company_id = current_company());
drop policy location_company on location;
create policy location_company on location using (company_id = current_company());
drop policy movement_company on movement;
create policy movement_company on movement using (company_id = current_company());
drop policy movement_lot_company on movement_lot;
create policy movement_lot_company on movement_lot using (company_id = current_company());
drop policy stock_company on stock;
create policy stock_company on stock using (company_id = current_company());
drop policy stock_minimum_company on stock_minimum;
create policy stock_minimum_company on stock_minimum using (company_id = current_company());
drop policy reservation_company on reservation;
create policy reservation_company on reservation using (company_id = current_company());

alter table warehouse no force row level security;
alter table location no force row level security;
alter table movement no force row level security;
alter table movement_lot no force row level security;
alter table stock no force row level security;
alter table stock_minimum no force row level security;
alter table reservation no force row level security;
