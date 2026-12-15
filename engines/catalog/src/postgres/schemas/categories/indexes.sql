-- La misma colación que el `ORDER BY` de la búsqueda, por la misma razón que en
-- `articles_name_folded`.
create index categories_name_folded on categories (name_folded collate "C", id collate "C");

-- Sin este índice, filtrar por hijos directos, armar el subárbol y comprobar que una
-- categoría no tiene hijas recorren la tabla entera (S13).
create index categories_parent on categories (parent_id);

-- Sin este índice, comprobar la referencia al quitar un atributo recorre la
-- declaración de todas las categorías (S13).
create index category_attributes_attribute on category_attributes (attribute_id);
