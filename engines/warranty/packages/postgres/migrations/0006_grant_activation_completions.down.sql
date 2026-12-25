-- 0006 down · Restaura las unicidades de activaciones por grant y fact_key.
alter table warranty.grant_activations
  add constraint grant_activations_grant_key unique (company_id, grant_id);
alter table warranty.grant_activations
  add constraint grant_activations_fact_key unique (company_id, grant_id, fact_key);
