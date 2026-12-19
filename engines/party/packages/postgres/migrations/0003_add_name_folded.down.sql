-- 0003 · Reversion de desarrollo: quita el nombre plegado y restaura el indice anterior.
drop index party.party_name_folded_search;
alter table party.party drop column name_folded;
create index party_name_search on party.party (company_id, lower(name));
