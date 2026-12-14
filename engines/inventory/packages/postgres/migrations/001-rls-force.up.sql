-- 001 · RLS de verdad: `force` en todas las tablas y `with check` explicito en todas las politicas.
--
-- La base que ya existe tiene las siete tablas con `enable` y politicas de solo `using`, asi que el
-- dueno de las tablas las esquiva. Esto sujeta al dueno (`force`) y declara por separado que filas se
-- escriben (`with check`), que es lo que el baseline ya trae desde `schema/08-row-level-security.sql`.
--
-- La funcion de la sesion no se toca: el cambio es de las tablas y de las politicas.

alter table warehouse force row level security;
alter table location force row level security;
alter table movement force row level security;
alter table movement_lot force row level security;
alter table stock force row level security;
alter table stock_minimum force row level security;
alter table reservation force row level security;

drop policy warehouse_company on warehouse;
create policy warehouse_company on warehouse
  using (company_id = current_company())
  with check (company_id = current_company());
drop policy location_company on location;
create policy location_company on location
  using (company_id = current_company())
  with check (company_id = current_company());
drop policy movement_company on movement;
create policy movement_company on movement
  using (company_id = current_company())
  with check (company_id = current_company());
drop policy movement_lot_company on movement_lot;
create policy movement_lot_company on movement_lot
  using (company_id = current_company())
  with check (company_id = current_company());
drop policy stock_company on stock;
create policy stock_company on stock
  using (company_id = current_company())
  with check (company_id = current_company());
drop policy stock_minimum_company on stock_minimum;
create policy stock_minimum_company on stock_minimum
  using (company_id = current_company())
  with check (company_id = current_company());
drop policy reservation_company on reservation;
create policy reservation_company on reservation
  using (company_id = current_company())
  with check (company_id = current_company());
