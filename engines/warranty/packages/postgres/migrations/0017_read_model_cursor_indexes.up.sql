-- 0017 · Indices de orden/cursor para read models de grants y reclamos.
--
-- La paginacion keyset de grants/cobertura/expiring ordena por (recorded_at, id) y los scans por
-- chunks avanzan con esa misma tupla; sin indice el planner ordena todo el conjunto elegible.
-- Los reclamos ordenan por (opened_at, id) para el cursor de listClaims. Se agregan indices
-- simples y no se duplican reglas de dominio en SQL.
create index grants_recorded_cursor_idx
  on warranty.grants (company_id, recorded_at, id collate "C");

create index grants_direction_recorded_cursor_idx
  on warranty.grants (company_id, direction, recorded_at, id collate "C");

create index claims_opened_cursor_idx
  on warranty.claims (company_id, opened_at, id collate "C");
