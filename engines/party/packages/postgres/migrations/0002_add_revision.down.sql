-- 0002 · Reversion de desarrollo: quita la revision optimista.
alter table party.party drop column revision;
