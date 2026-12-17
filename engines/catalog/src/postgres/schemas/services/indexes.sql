-- El orden de búsqueda se apoya en el nombre plegado, con el id de desempate para que las
-- páginas sean estables (S7). Las dos columnas van con la colación del `ORDER BY`: un índice
-- con la colación de la base no ordena igual y el planificador termina ordenando la tabla
-- entera en cada página. `company_id` va adelante por el alcance.
create index services_name_folded on services (company_id, name_folded collate "C", id collate "C");

-- Sin este índice, comprobar la referencia al quitar una categoría recorre todos los
-- servicios (S3).
create index services_category on services (company_id, category_id);

-- Las claves foráneas hijas ya quedan cubiertas como prefijo de las claves primarias y del
-- único `(company_id, service_variant_id, position)`, `(company_id, service_id, position)` y
-- `(company_id, service_id, position)`, así que no se agregan índices redundantes.
