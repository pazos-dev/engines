-- 0006 · Permite completar una activacion pendiente con un nuevo hecho auditado.
-- Conserva los hechos previos y quita las unicidades por grant/fact_key; el comando serializado
-- por grant garantiza una sola activacion efectiva y detecta conflictos de hechos.
alter table warranty.grant_activations drop constraint grant_activations_grant_key;
alter table warranty.grant_activations drop constraint grant_activations_fact_key;
