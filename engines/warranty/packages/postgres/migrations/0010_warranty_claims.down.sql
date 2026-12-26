-- 0010 down · Quita solo reclamos, transiciones y evidencia del motor; conserva grants y demas.
drop table warranty.claim_evidence;
drop table warranty.claim_transitions;
drop table warranty.claims;
drop function warranty.enforce_claim_evidence_history();
drop function warranty.reject_claim_transition_mutation();
drop function warranty.enforce_claim_mutation();
