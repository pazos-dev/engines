-- 0009 · Reingreso (S35): lo entregado que volvio al taller. Solo se agrega. Cada salida declara ademas
-- si es el equipo de sus entradas (`replaces_item`) o una parte.
--
-- Las salidas anteriores con entradas de origen quedan como reemplazo, que es como se trataban:
-- entregarlas sacaba las entradas y borraba sus claves. Las que no tienen origen, como parte.
--
-- Reingresos: solo se agregan. `after_handovers` es la
-- cantidad de entregas de la orden hasta ese momento: ordena reingresos y entregas sin usar el reloj.
--
-- Las entregas anteriores a esta migracion cuentan igual: sobre esas cosas hay que registrar el
-- reingreso antes de volver a trabajar, guardar su clave o entregarlas.
--
-- Recuperacion: si la migracion falla, el runner revierte la transaccion completa y no registra la
-- version; volver a correrla reintenta desde cero.

create table workorder.order_reentries (
  company_id text not null,
  order_id text not null,
  position integer not null check (position >= 1),
  id text not null,
  things jsonb not null,
  brought_by text not null,
  received_by text not null,
  at timestamptz not null,
  after_handovers integer not null,
  primary key (company_id, order_id, position),
  foreign key (company_id, order_id) references workorder.orders (company_id, id),
  foreign key (company_id, order_id, after_handovers)
    references workorder.order_handovers (company_id, order_id, position)
);

alter table workorder.order_reentries enable row level security;
alter table workorder.order_reentries force row level security;
create policy tenant_isolation on workorder.order_reentries for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));

alter table workorder.order_outputs add column replaces_item boolean not null default false;

-- Sin FORCE el dueno ve las filas de todas las empresas; la transaccion lo restituye si algo falla.
alter table workorder.order_outputs no force row level security;
update workorder.order_outputs set replaces_item = true where jsonb_array_length(item_ids) > 0;
alter table workorder.order_outputs force row level security;

-- Sin default: quien escribe una salida lo declara.
alter table workorder.order_outputs alter column replaces_item drop default;
alter table workorder.order_outputs add constraint order_outputs_replaces_item_check
  check (not replaces_item or jsonb_array_length(item_ids) > 0);
