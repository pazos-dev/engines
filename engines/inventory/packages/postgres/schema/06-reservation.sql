create table reservation (
  company_id   text not null,
  id           text not null,
  article_id   text not null,
  warehouse_id text not null,
  lot_id       text,
  location_id  text,
  quantity           integer not null check (quantity > 0),
  remaining_quantity integer not null,
  status             text not null,
  reference          text not null,
  expires_at         timestamptz,
  primary key (company_id, id),
  foreign key (company_id, warehouse_id) references warehouse (company_id, id) on delete restrict,
  foreign key (company_id, location_id) references location (company_id, id) on delete restrict,
  constraint reservation_status_check
    check (status in ('active', 'confirmed', 'consumed', 'released', 'expired')),
  constraint reservation_remaining_quantity_range
    check (remaining_quantity >= 0 and remaining_quantity <= quantity),
  constraint reservation_remaining_quantity_status
    check (
      (status in ('active', 'confirmed') and remaining_quantity > 0)
      or (status in ('consumed', 'released') and remaining_quantity = 0)
      or status = 'expired'
    )
);

-- `findActiveFor` filtra por par y le importan las abiertas —activas y confirmadas—: el parcial es
-- el indice de esa consulta, y las filas cerradas no lo engordan.
create index reservation_active_pair on reservation (company_id, article_id, warehouse_id) where status in ('active', 'confirmed');

-- `findByReference` filtra por referencia.
create index reservation_reference on reservation (company_id, reference);

-- Lado referenciante de las claves foraneas. El del par activo no sirve para el chequeo de
-- `warehouse_id`: el almacen va tercero y el chequeo no filtra por estado.
create index reservation_warehouse on reservation (company_id, warehouse_id);
create index reservation_location on reservation (company_id, location_id);
