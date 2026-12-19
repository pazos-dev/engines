-- 0003 · Nombre plegado para busqueda: minusculas sin diacriticos, calculado por la aplicacion.
--
-- El backfill cubre los diacriticos latinos mas comunes (Latin-1) para filas existentes; las
-- escrituras nuevas guardan el plegado exacto de `foldPartyName` (NFD sin diacriticos).
alter table party.party add column name_folded text;

update party.party
set name_folded = lower(
  translate(
    name,
    'ÁÀÄÂÃÅáàäâãåÉÈËÊéèëêÍÌÏÎíìïîÓÒÖÔÕóòöôõÚÙÜÛúùüûÑñÇçÝýŸÿ',
    'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuNnCcYyYy'
  )
);

alter table party.party alter column name_folded set not null;

drop index party.party_name_search;
create index party_name_folded_search on party.party (company_id, name_folded);
