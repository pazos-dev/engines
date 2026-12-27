-- 0011 down · Quita solo resoluciones, lineas y reservas del motor; conserva grants y reclamos.
drop table warranty.grant_coverage_reservations;
drop table warranty.claim_resolutions;
drop table warranty.claim_resolution_lines;
drop table warranty.claim_resolution_revisions;
alter table warranty.claims
  drop constraint claims_company_id_id_grant_id_key;
drop function warranty.enforce_coverage_reservation_mutation();
drop function warranty.enforce_claim_resolution_pointer();
drop function warranty.reject_claim_resolution_mutation();
drop function warranty.enforce_claim_resolution_line_limit();
