-- La asignacion resuelta de un movimiento: que identidad recibio que cantidad, lado por lado.
--
-- Existe porque la salida por defecto no nombra lote: el motor reparte la cantidad entre las identidades
-- del par —lote y ubicacion— por primera entrada del lote y guarda el reparto. Sin esta tabla el historial
-- no podria reproducir la existencia por lote: la reconstruccion volveria a repartir con el orden de
-- llegada de hoy y diria algo que no paso.
--
-- `side` es el lado del hecho (`in`/`out`) y el almacen no esta: ya lo dice `movement`. La cantidad de las
-- filas de un lado suma la cantidad del movimiento, y esa comprobacion vive en el dominio, porque es una
-- regla del hecho y no de esta tabla.
--
-- La clave lleva lote y ubicacion con el mismo criterio que `stock`: `nulls not distinct`, porque el lote
-- nulo es un valor —la existencia sin lote— y dos filas iguales no pueden existir. Un movimiento que
-- declara su lote no escribe ninguna fila aca.
create table movement_lot (
  company_id   text not null,
  movement_id  text not null,
  side         text not null check (side in ('in', 'out')),
  lot_id       text,
  location_id  text,
  quantity     integer not null check (quantity > 0),
  unique nulls not distinct (company_id, movement_id, side, lot_id, location_id),
  foreign key (company_id, movement_id) references movement (company_id, id) on delete restrict,
  foreign key (company_id, location_id) references location (company_id, id) on delete restrict
);

-- El unico de arriba ya resuelve la lectura del lector —empresa y movimiento— y el chequeo de la clave
-- foranea del movimiento. El de la ubicacion no: un `delete from location` pregunta por la ubicacion sola,
-- y sin este indice recorre la tabla entera. Es parcial porque la fila sin ubicar no la pregunta nadie.
create index movement_lot_location on movement_lot (company_id, location_id) where location_id is not null;
