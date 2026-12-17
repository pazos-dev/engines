create index compatibilities_article on compatibilities (company_id, article_id, declared_at);

-- El objetivo vacío cubre cualquier equipo: se encuentra sin tocar los pares.
create index compatibilities_empty_target on compatibilities (company_id, id collate "C") where target_count = 0;

-- El equipo se busca por par, no recorriendo los enunciados del catálogo.
create index compatibility_targets_pair on compatibility_targets (company_id, attribute_id, value_folded);
