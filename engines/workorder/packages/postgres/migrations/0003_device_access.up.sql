-- 0003 · Claves de acceso de los equipos (S32, R7): una por entrada de una orden, guardada solo
-- cifrada por el puerto del host. Las filas se borran, no se marcan: al entregar la cosa o cuando
-- deja el taller. Fuera de la tabla de la entrada para que ninguna lectura de la orden la alcance.
-- Los grants del rol de aplicacion (select, insert, update, delete) los administra el host.
--
-- Recuperacion: si la migracion falla, el runner revierte la transaccion completa y no registra la
-- version; volver a correrla reintenta desde cero.

create table workorder.device_access (
  company_id text not null,
  order_id text not null,
  item_id text not null,
  ciphertext text not null check (ciphertext <> ''),
  primary key (company_id, order_id, item_id),
  foreign key (company_id, order_id, item_id)
    references workorder.order_items (company_id, order_id, id)
);

alter table workorder.device_access enable row level security;
alter table workorder.device_access force row level security;

create policy tenant_isolation on workorder.device_access for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
