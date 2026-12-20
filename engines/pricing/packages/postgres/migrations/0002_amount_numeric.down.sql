-- 0002 · Reversion de desarrollo: vuelve a bigint (puede fallar si hay importes fuera de 64 bits).
alter table pricing.price_entries
  drop constraint price_entries_amount_non_negative;
alter table pricing.offers
  drop constraint offers_amount_non_negative;

alter table pricing.price_entries
  alter column amount_minor_units type bigint using amount_minor_units::bigint;
alter table pricing.offers
  alter column amount_minor_units type bigint using amount_minor_units::bigint;

alter table pricing.price_entries
  add constraint price_entries_amount_non_negative check (amount_minor_units >= 0);
alter table pricing.offers
  add constraint offers_amount_non_negative check (amount_minor_units >= 0);
