-- Aislamiento por empresa.
--
-- Cada tabla devuelve y acepta solo las filas de la empresa de la sesion, leida de `app.company_id`.
-- El adaptador la fija con `set local` adentro de la transaccion, asi que el valor vive lo que vive
-- la transaccion y no queda pegado a una conexion del pool. Sin el ajuste, `current_setting` devuelve
-- nulo, la comparacion da nulo y no pasa ninguna fila: falla cerrado, que es lo unico aceptable para
-- un limite entre empresas.
--
-- Esto es la red, no el aislamiento: cada consulta del adaptador filtra por `company_id` por su
-- cuenta, y la politica existe para que una consulta que se olvide de hacerlo no devuelva de mas.
--
-- `force` y no solo `enable`: con `enable` el dueno de las tablas esquiva las politicas, asi que el
-- dia que una consulta olvide el filtro o alguien conecte con el rol de dueno no hay red. `force`
-- sujeta tambien al dueno, y por eso la siembra y el mantenimiento corren con un rol explicito con
-- `bypassrls` (README, «Los dos roles»); un superusuario siempre esquiva las politicas. La
-- aplicacion se conecta con un rol que ni es dueno ni alcanza todas las filas.
--
-- Cada politica declara `using` y `with check`: el primero decide que filas se ven y se pueden tocar,
-- el segundo que filas se pueden escribir. Declararlos por separado deja escrito que una fila que la
-- politica no deja ver tampoco se puede insertar ni actualizar hacia otra empresa.
create or replace function current_company() returns text
  language sql
  stable
  as $$ select current_setting('app.company_id', true) $$;

alter table warehouse enable row level security;
alter table location enable row level security;
alter table movement enable row level security;
alter table movement_lot enable row level security;
alter table stock enable row level security;
alter table stock_minimum enable row level security;
alter table reservation enable row level security;

alter table warehouse force row level security;
alter table location force row level security;
alter table movement force row level security;
alter table movement_lot force row level security;
alter table stock force row level security;
alter table stock_minimum force row level security;
alter table reservation force row level security;

create policy warehouse_company on warehouse
  using (company_id = current_company())
  with check (company_id = current_company());
create policy location_company on location
  using (company_id = current_company())
  with check (company_id = current_company());
create policy movement_company on movement
  using (company_id = current_company())
  with check (company_id = current_company());
create policy movement_lot_company on movement_lot
  using (company_id = current_company())
  with check (company_id = current_company());
create policy stock_company on stock
  using (company_id = current_company())
  with check (company_id = current_company());
create policy stock_minimum_company on stock_minimum
  using (company_id = current_company())
  with check (company_id = current_company());
create policy reservation_company on reservation
  using (company_id = current_company())
  with check (company_id = current_company());
