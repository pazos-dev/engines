-- 0002 · Revision optimista del tercero: numero de version por fila para actualizacion condicional.
--
-- Va en migracion aparte: la 0001 ya se publico y su checksum no se puede cambiar. El indice
-- party_name_search de 0001 sigue sirviendo igualdad y prefijos; la busqueda por subcadena con
-- strpos no lo aprovecha (evaluar pg_trgm cuando el volumen lo justifique).
alter table party.party
  add column revision integer not null default 1 check (revision >= 1);
