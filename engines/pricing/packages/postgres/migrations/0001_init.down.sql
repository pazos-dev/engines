-- 0001 · Reversion de desarrollo: elimina las tablas del schema pricing; schema y libro quedan.
-- La extension btree_gist no se elimina porque es un objeto compartido de la base.
drop table pricing.idempotency_keys;
drop table pricing.offers;
drop table pricing.price_entries;
drop table pricing.price_lists;
