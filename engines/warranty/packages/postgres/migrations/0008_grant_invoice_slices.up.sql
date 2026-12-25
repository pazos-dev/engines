-- 0008 · Slices de factura por garantia para activar cobertura parcial sin duplicarla.
-- Cada fila registra la porcion (cantidad o unidad) de una garantia cubierta por un hecho de
-- factura correlacionado; la suma se valida en el comando bajo lock por grant.
create table warranty.grant_invoice_slices (
  company_id text not null,
  grant_id text not null,
  fact_id text not null,
  source_document_id text not null,
  source_line_id text,
  quantity text,
  unit_id text,
  occurred_at timestamptz not null,
  recorded_at timestamptz not null,
  primary key (company_id, grant_id, fact_id),
  constraint grant_invoice_slices_shape_check check (
    (
      quantity is not null
      and unit_id is null
      and quantity ~ '^[0-9]+(\.[0-9]{1,12})?$'
      and quantity !~ '^0+(\.0+)?$'
    )
    or (quantity is null and unit_id is not null and btrim(unit_id) <> '')
  ),
  constraint grant_invoice_slices_text_check check (
    btrim(fact_id) <> '' and btrim(source_document_id) <> ''
    and (source_line_id is null or btrim(source_line_id) <> '')
  ),
  constraint grant_invoice_slices_grant_fk foreign key (company_id, grant_id)
    references warranty.grants (company_id, id)
);

create index grant_invoice_slices_grant_idx
  on warranty.grant_invoice_slices (company_id, grant_id, recorded_at, fact_id);

create function warranty.reject_grant_invoice_slice_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'grant invoice slices are immutable' using errcode = '55000';
end;
$$;

create trigger grant_invoice_slices_immutable
  before update or delete on warranty.grant_invoice_slices
  for each row execute function warranty.reject_grant_invoice_slice_mutation();

alter table warranty.grant_invoice_slices enable row level security;
alter table warranty.grant_invoice_slices force row level security;

create policy tenant_isolation on warranty.grant_invoice_slices
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
