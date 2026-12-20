-- 0002 · Importes en numeric: Money usa bigint de precision arbitraria y bigint de Postgres corta en 64 bits.
-- Conserva las filas existentes y solo cambia el tipo y los checks de importe.
alter table pricing.price_entries
  drop constraint price_entries_amount_non_negative;
alter table pricing.offers
  drop constraint offers_amount_non_negative;

alter table pricing.price_entries
  alter column amount_minor_units type numeric using amount_minor_units::numeric;
alter table pricing.offers
  alter column amount_minor_units type numeric using amount_minor_units::numeric;

alter table pricing.price_entries
  add constraint price_entries_amount_non_negative check (
    amount_minor_units >= 0 and amount_minor_units::text ~ '^[0-9]+$'
  );
alter table pricing.offers
  add constraint offers_amount_non_negative check (
    amount_minor_units >= 0 and amount_minor_units::text ~ '^[0-9]+$'
  );
