-- Esquema del adaptador Postgres del inventario.
--
-- Este archivo es el **baseline**: la fuente canonica de la creacion desde cero. Lo aplica
-- `psql "$DATABASE_URL" -f schema.sql` y lo aplica tambien `pnpm migrate` sobre una base vacia, que
-- despues registra en `schema_migrations` que las migraciones incrementales ya estan adentro. Una base
-- que ya existe no se recrea: `migrations/` la lleva al mismo esquema con `pnpm migrate` (S4, S5).
--
-- `schema.sql` es el indice de inclusiones: cada tabla vive en `schema/`, con un prefijo numerico que
-- es el orden en que se puede crear. `\ir` resuelve la ruta contra este archivo y no contra el
-- directorio desde donde se corre, asi que la reconstruccion funciona igual desde cualquier lado.
-- Los triggers y las vistas entran despues de las tablas, cada uno en su carpeta
-- (`schema/triggers/`, `schema/views/`). El aislamiento va ultimo porque necesita las siete tablas
-- creadas: `schema/08-row-level-security.sql`.
--
-- Requiere Postgres 15 o superior: `UNIQUE NULLS NOT DISTINCT` de `stock` y de `movement_lot` depende de
-- eso.
--
-- `company_id` esta en las siete tablas y forma parte de la clave: la empresa es duena de sus datos y
-- dos empresas pueden usar el mismo codigo. El aislamiento tiene dos capas —cada consulta filtra por
-- `company_id` y cada tabla tiene su politica, con `force` y `with check`— y la aplicacion se conecta
-- con un rol que no es el dueno de estas tablas ni alcanza todas las filas; la conexion de
-- mantenimiento es la de un rol con `bypassrls`, la unica que enumera empresas para reconstruirlas
-- todas sin quedar sujeta a las politicas.
--
-- `article_id` no lleva clave foranea: los articulos son de otro modulo. El lote tampoco: es un
-- identificador opaco que el inventario guarda, no un catalogo que el inventario mantenga. La
-- empresa tambien es de otro modulo, y por eso `company_id` no tiene a que apuntar aca.

-- El drop va primero y es total, en orden inverso al de creacion: `cascade` se lleva las claves
-- foraneas, los indices y las politicas, y es lo que hace que reconstruir sobre una base con el
-- esquema viejo no choque con una dependencia.
drop table if exists movement_lot cascade;
drop table if exists reservation cascade;
drop table if exists stock cascade;
drop table if exists stock_minimum cascade;
drop table if exists movement cascade;
drop table if exists location cascade;
drop table if exists warehouse cascade;

-- La funcion del aislamiento se tira despues de las tablas que la usan, y con `create or replace`
-- vuelve a quedar con la definicion de este archivo.
drop function if exists current_company();

\ir schema/01-warehouse.sql
\ir schema/02-location.sql
\ir schema/03-movement.sql
\ir schema/04-stock.sql
\ir schema/05-stock-minimum.sql
\ir schema/06-reservation.sql
\ir schema/07-movement-lot.sql
\ir schema/08-row-level-security.sql
