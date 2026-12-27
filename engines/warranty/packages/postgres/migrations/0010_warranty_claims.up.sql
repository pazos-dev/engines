-- 0010 · Reclamos de garantia, transiciones append-only y evidencia auditada con RLS forzada.
--
-- Cada reclamo referencia su garantia y una contraparte opaca por empresa, conserva cantidad
-- exacta positiva, estado persistido de siete valores, version optimista y autorizacion externa
-- opcional para aperturas tardias. La evidencia no borra filas: registra retiro con actor/motivo.
-- Las transiciones son hechos inmutables por version; los terminales no cambian ni se reabren.
create table warranty.claims (
  company_id text not null,
  id text not null,
  grant_id text not null,
  counterparty_id text not null,
  quantity text not null,
  description text not null,
  status text not null check (
    status in (
      'open',
      'inReview',
      'approved',
      'inExecution',
      'resolved',
      'rejected',
      'cancelled'
    )
  ),
  actor_id text not null,
  opened_at timestamptz not null,
  closed_at timestamptz,
  version integer not null check (version >= 1),
  related_claim_id text,
  authorization_reference text,
  authorization_reason text,
  authorization_evidence_document_id text,
  primary key (company_id, id),
  constraint claims_id_check check (btrim(id) <> ''),
  constraint claims_grant_check check (btrim(grant_id) <> ''),
  constraint claims_counterparty_check check (btrim(counterparty_id) <> ''),
  constraint claims_description_check check (btrim(description) <> ''),
  constraint claims_actor_check check (btrim(actor_id) <> ''),
  constraint claims_quantity_check check (
    quantity ~ '^[0-9]+(\.[0-9]{1,12})?$'
    and quantity !~ '^0+(\.0+)?$'
  ),
  constraint claims_closed_at_check check (
    (
      status in ('resolved', 'rejected', 'cancelled')
      and closed_at is not null
    )
    or (
      status in ('open', 'inReview', 'approved', 'inExecution')
      and closed_at is null
    )
  ),
  constraint claims_authorization_check check (
    (
      authorization_reference is null
      and authorization_reason is null
      and authorization_evidence_document_id is null
    )
    or (
      authorization_reference is not null
      and btrim(authorization_reference) <> ''
      and authorization_reason is not null
      and btrim(authorization_reason) <> ''
      and authorization_evidence_document_id is not null
      and btrim(authorization_evidence_document_id) <> ''
    )
  ),
  constraint claims_related_check check (
    related_claim_id is null or (btrim(related_claim_id) <> '' and related_claim_id <> id)
  ),
  constraint claims_grant_fk foreign key (company_id, grant_id)
    references warranty.grants (company_id, id),
  constraint claims_related_fk foreign key (company_id, related_claim_id)
    references warranty.claims (company_id, id)
);

create index claims_status_opened_idx
  on warranty.claims (company_id, status, opened_at, id);
create index claims_grant_opened_idx
  on warranty.claims (company_id, grant_id, opened_at, id);
create index claims_counterparty_opened_idx
  on warranty.claims (company_id, counterparty_id, opened_at, id);

create function warranty.enforce_claim_mutation() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'claims cannot be deleted' using errcode = '55000';
  end if;
  if new.company_id <> old.company_id
     or new.id <> old.id
     or new.grant_id <> old.grant_id
     or new.counterparty_id <> old.counterparty_id
     or new.quantity <> old.quantity
     or new.description <> old.description
     or new.actor_id <> old.actor_id
     or new.opened_at <> old.opened_at
     or new.related_claim_id is distinct from old.related_claim_id
     or new.authorization_reference is distinct from old.authorization_reference
     or new.authorization_reason is distinct from old.authorization_reason
     or new.authorization_evidence_document_id is distinct from old.authorization_evidence_document_id
  then
    raise exception 'claim immutable fields cannot change' using errcode = '55000';
  end if;
  if old.status in ('resolved', 'rejected', 'cancelled') then
    raise exception 'terminal claim cannot be changed or reopened' using errcode = '55000';
  end if;
  if new.status <> old.status and not (
    (old.status = 'open' and new.status in ('inReview', 'cancelled'))
    or (old.status = 'inReview' and new.status in ('approved', 'rejected', 'cancelled'))
    or (old.status = 'approved' and new.status in ('inExecution', 'resolved', 'cancelled'))
    or (old.status = 'inExecution' and new.status in ('resolved', 'cancelled'))
  ) then
    raise exception 'claim status transition is not allowed' using errcode = '23514';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'claim version must increase by exactly one' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger claims_immutable
  before update or delete on warranty.claims
  for each row execute function warranty.enforce_claim_mutation();

create table warranty.claim_transitions (
  company_id text not null,
  claim_id text not null,
  version integer not null check (version >= 2),
  previous_status text not null check (
    previous_status in (
      'open',
      'inReview',
      'approved',
      'inExecution',
      'resolved',
      'rejected',
      'cancelled'
    )
  ),
  new_status text not null check (
    new_status in (
      'open',
      'inReview',
      'approved',
      'inExecution',
      'resolved',
      'rejected',
      'cancelled'
    )
  ),
  recorded_at timestamptz not null,
  actor_id text not null check (btrim(actor_id) <> ''),
  reason text check (reason is null or btrim(reason) <> ''),
  authorization_reference text,
  authorization_reason text,
  authorization_evidence_document_id text,
  primary key (company_id, claim_id, version),
  constraint claim_transitions_status_change_check check (previous_status <> new_status),
  constraint claim_transitions_authorization_check check (
    (
      authorization_reference is null
      and authorization_reason is null
      and authorization_evidence_document_id is null
    )
    or (
      authorization_reference is not null
      and btrim(authorization_reference) <> ''
      and authorization_reason is not null
      and btrim(authorization_reason) <> ''
      and authorization_evidence_document_id is not null
      and btrim(authorization_evidence_document_id) <> ''
    )
  ),
  constraint claim_transitions_claim_fk foreign key (company_id, claim_id)
    references warranty.claims (company_id, id)
);

create function warranty.reject_claim_transition_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'claim transitions are append-only' using errcode = '55000';
end;
$$;

create trigger claim_transitions_immutable
  before update or delete on warranty.claim_transitions
  for each row execute function warranty.reject_claim_transition_mutation();

create table warranty.claim_evidence (
  company_id text not null,
  claim_id text not null,
  document_id text not null,
  kind text not null check (
    kind in (
      'purchase-proof',
      'photo',
      'video',
      'technical-report',
      'serial-proof',
      'other'
    )
  ),
  description text check (description is null or btrim(description) <> ''),
  added_at timestamptz not null,
  actor_id text not null check (btrim(actor_id) <> ''),
  removed_at timestamptz,
  removed_actor_id text,
  removal_reason text,
  primary key (company_id, claim_id, document_id),
  constraint claim_evidence_document_check check (btrim(document_id) <> ''),
  constraint claim_evidence_removal_check check (
    (
      removed_at is null
      and removed_actor_id is null
      and removal_reason is null
    )
    or (
      removed_at is not null
      and removed_actor_id is not null
      and btrim(removed_actor_id) <> ''
      and removal_reason is not null
      and btrim(removal_reason) <> ''
    )
  ),
  constraint claim_evidence_claim_fk foreign key (company_id, claim_id)
    references warranty.claims (company_id, id)
);

create function warranty.enforce_claim_evidence_history() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'claim evidence history cannot be deleted' using errcode = '55000';
  end if;
  if new.company_id <> old.company_id
     or new.claim_id <> old.claim_id
     or new.document_id <> old.document_id
     or new.kind <> old.kind
     or new.description is distinct from old.description
     or new.added_at <> old.added_at
     or new.actor_id <> old.actor_id
  then
    raise exception 'claim evidence reference is immutable' using errcode = '55000';
  end if;
  if old.removed_at is not null then
    raise exception 'claim evidence removal is final' using errcode = '55000';
  end if;
  return new;
end;
$$;

create trigger claim_evidence_history
  before update or delete on warranty.claim_evidence
  for each row execute function warranty.enforce_claim_evidence_history();

alter table warranty.claims enable row level security;
alter table warranty.claims force row level security;

create policy tenant_isolation on warranty.claims
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table warranty.claim_transitions enable row level security;
alter table warranty.claim_transitions force row level security;

create policy tenant_isolation on warranty.claim_transitions
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table warranty.claim_evidence enable row level security;
alter table warranty.claim_evidence force row level security;

create policy tenant_isolation on warranty.claim_evidence
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
