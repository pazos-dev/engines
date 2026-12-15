-- 100 · Los roles de una membresia (S19, D27, D35).
--
-- Esta tabla es el punto de D35: sus dos claves foraneas llevan `company_id` y apuntan a los pares
-- `(company_id, membership_id)` y `(company_id, role_id)`. Asi, una membresia de la compania A no
-- puede recibir un rol de la compania B aunque el id del rol exista y sea valido: la base rechaza la
-- fila antes de que el codigo pueda olvidarse de comprobarlo.
--
-- El unico es `(membership_id, role_id)`: asignar dos veces el mismo rol a la misma membresia es la
-- misma fila, no un privilegio doble.

create table membership_role (
  company_id uuid not null,
  membership_id uuid not null,
  role_id uuid not null,
  created_at timestamptz not null default now(),

  constraint membership_role_pk primary key (membership_id, role_id),
  constraint membership_role_membership_fk
    foreign key (company_id, membership_id) references membership (company_id, id),
  constraint membership_role_role_fk
    foreign key (company_id, role_id) references role (company_id, id)
);

-- `RoleRepository.countMembers` cuenta asignaciones por compania y rol, y `DeleteRole` corre bajo el
-- lock de la compania (L28). El indice hace ese conteo una lectura de indice.
create index membership_role_role_idx on membership_role (company_id, role_id);
