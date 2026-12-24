-- 0002 · Reversion de desarrollo: elimina la configuracion tributaria y de redondeo.
drop table billing.rounding_policies;
drop table billing.tax_definitions;
