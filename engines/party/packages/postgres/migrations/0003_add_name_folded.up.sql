-- 0003 · Nombre plegado para busqueda: minusculas sin diacriticos, calculado por la aplicacion.
--
-- El backfill corre con el rol dueno de las tablas: bajo FORCE RLS y sin `app.company_id` fijado no
-- veria filas. Se suspende FORCE dentro de esta misma transaccion (la politica sigue activa para el
-- resto de los roles) y se restaura antes de exigir NOT NULL. El backfill cubre los diacriticos
-- latinos mas comunes (Latin-1); las escrituras nuevas guardan el plegado exacto de `foldPartyName`.
alter table party.party add column name_folded text;

alter table party.party no force row level security;

update party.party
set name_folded = lower(
  translate(
    name,
    'ÁÀÄÂÃÅáàäâãåÉÈËÊéèëêÍÌÏÎíìïîÓÒÖÔÕóòöôõÚÙÜÛúùüûÑñÇçÝýŸÿ',
    'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuNnCcYyYy'
  )
);

alter table party.party force row level security;

alter table party.party alter column name_folded set not null;

drop index party.party_name_search;
create index party_name_folded_search on party.party (company_id, name_folded);
