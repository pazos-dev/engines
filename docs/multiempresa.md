# Multiempresa — contexto de empresa y RLS

Contrato transversal que todo adaptador PostgreSQL de un motor y el host deben cumplir para aislar
los datos de cada empresa: de dónde sale el ámbito, cómo vive en la conexión del pool y cómo lo hace
cumplir PostgreSQL con Row Level Security (RLS). Decisiones D2 y spec S12 de `odd/tasks/erp-modular.md`.
Ver también `docs/migraciones.md`, `docs/outbox-inbox.md` y `docs/idempotencia.md`.

## 1. Vocabulario

- **Empresa (`Company`)**: unidad operativa y ámbito de los datos. `companyId` es un identificador
  opaco (`text`) emitido por Identity. La empresa no es un campo de negocio de los DTOs: no viaja en
  comandos ni en respuestas.
- **`CompanyScope`**: `{ companyId: string; actorId?: string }`, el ámbito ya autorizado de una
  operación. `actorId` es opaco y solo existe para auditoría.
- **`Tenant`**: cliente del SaaS que contrata (`docs/saas-contracts.md`). Un tenant puede operar una o
  más empresas. El aislamiento de datos es por `Company`, nunca por `Tenant`.
- **Unidad de trabajo (UoW)**: una conexión tomada del pool con una transacción abierta y la empresa
  fijada dentro de esa transacción.

## 2. De dónde sale el ámbito

1. Identity autentica la sesión y resuelve membresía y permisos.
2. El host construye el `CompanyScope` desde esa sesión autenticada. Nunca desde un `companyId` que
   mande el frontend (body, query, header, path) ni desde un parámetro de un comando de negocio.
3. El host entrega el `CompanyScope` al adaptador del motor al invocar la operación.
4. La API pública de un motor no acepta `companyId` como parámetro ni lo devuelve en sus DTOs (D2).

Cuando una operación tiene que actuar sobre una empresa distinta de la del request original (por
ejemplo el coordinador de outbox, `docs/outbox-inbox.md`), el ámbito se arma desde la fila persistida
por el host, jamás desde el request original.

## 3. Ciclo de vida del adaptador y del contexto

- **Pool compartido, contexto no**: hay un pool de conexiones por proceso, compartido entre empresas.
  El adaptador o su unidad de trabajo se construye con el `CompanyScope` de la operación y no se
  guarda como singleton entre empresas: no existe un adaptador sin ámbito que pueda abrir una
  conexión, ni un adaptador que cambie de empresa sin abrir una unidad de trabajo nueva.
- **Fijar el ámbito al abrir la transacción**: la variable es `app.company_id`, la misma que ya usan
  los adaptadores existentes de Inventory y Catalog y sus políticas de RLS. Sobre la conexión ya
  tomada del pool, el adaptador la fija de forma transacción-local:

  ```sql
  BEGIN;
  -- cualquiera de las dos formas dura la transacción:
  SELECT set_config('app.company_id', $1, true);   -- o: SET LOCAL app.company_id = '<companyId>'
  -- trabajo de la unidad de trabajo, todo dentro de la misma transacción
  COMMIT;
  ```

  Las dos formas duran la transacción: al terminar (commit o rollback) la conexión vuelve al pool
  sin ámbito. El contrato no obliga a una forma; el adaptador elige según su requisito
  transaccional. En `REPEATABLE READ` el primer `SELECT` fija la foto y `set_config` es un `SELECT`:
  un adaptador que necesita bloquear primero y leer después fija el ámbito con `SET LOCAL`
  (sentencia de utilidad que no toma snapshot), como hace Inventory
  (`engines/inventory/packages/postgres/src/pg/session.ts`). Prohibido fijar `app.company_id` a nivel
  de sesión (`set_config(..., false)` o `SET app.company_id = ...` fuera de una transacción).
- **Sin ámbito no hay acceso**: con `current_setting('app.company_id', true)` en NULL o vacío, las
  políticas filtran todas las filas y rechazan toda escritura (deny by default). El adaptador no
  compensa eso con filtros propios.
- Una conexión del pool atiende una sola unidad de trabajo a la vez. El ámbito nunca se comparte entre
  dos operaciones concurrentes. El patrón sigue siendo válido con poolers en modo transacción.
- El patrón de transacción compartida entre adaptadores (misma unidad de trabajo, D5/D17) reutiliza
  la transacción abierta con su ámbito: el segundo adaptador no re-fija `app.company_id`, usa la que
  ya está fijada, y ambos operan sobre la misma empresa.

## 4. Esquema de las tablas de negocio

- Toda tabla de negocio tiene `company_id text not null`.
- Las claves primarias y las restricciones de unicidad incluyen `company_id`:
  `primary key (company_id, id)`, `unique (company_id, ...)`. Ningún único de negocio puede declararse
  sin `company_id`.
- **Integridad referencial entre empresas**: las relaciones entre tablas de negocio usan claves
  foráneas compuestas `(company_id, x_id) references padre (company_id, id)`. La verificación de
  integridad referencial de PostgreSQL no está sujeta a RLS: una FK simple por `id` permitiría que un
  movimiento de la empresa A apunte a un depósito de la empresa B.

  ```sql
  create table warehouse (
    id text not null,
    company_id text not null,
    name text not null,
    primary key (company_id, id)
  );

  create table movement (
    id text not null,
    company_id text not null,
    warehouse_id text not null,
    primary key (company_id, id),
    foreign key (company_id, warehouse_id) references warehouse (company_id, id)
  );
  ```

- **Índices**: los que exigen las claves y los únicos incluyen `company_id`. El resto de los índices
  se decide por consulta y benchmark, sin regla de que todos lideren con `company_id` (una búsqueda
  puede liderar por la columna de filtro y dejar `company_id` como filtro de la política).
- Las tablas de outbox, inbox e idempotencia son tablas de negocio para esta regla: llevan
  `company_id`, RLS y FK compuestas.

## 5. RLS

Cada tabla de negocio:

```sql
alter table warehouse enable row level security;
alter table warehouse force row level security;

create policy tenant_isolation on warehouse
  for all
  using (company_id = current_setting('app.company_id', true))
  with check (company_id = current_setting('app.company_id', true));
```

- `ENABLE` + `FORCE ROW LEVEL SECURITY` en todas las tablas de negocio.
- Política con `USING` y `WITH CHECK` contra `current_setting('app.company_id', true)`: la lectura
  filtra filas ajenas y la escritura rechaza `company_id` ajeno. Si la variable no está fijada,
  `current_setting` devuelve NULL, la comparación no es verdadera y la fila queda fuera de toda
  lectura y de toda escritura. Los adaptadores existentes de Inventory y Catalog ya cumplen esta
  forma y conservan su variable.
- **Roles**: el rol de la aplicación no es owner de las tablas ni tiene `BYPASSRLS`; solo tiene
  `SELECT`, `INSERT`, `UPDATE` y `DELETE` sobre su schema. Las migraciones (`docs/migraciones.md`)
  corren con un rol owner separado, que nunca usa el proceso de aplicación. El owner también queda
  sujeto a RLS por `FORCE`.
- **Excepción declarada**: las tablas globales de Identity (usuarios, compañías, membresías entre
  empresas) son globales por diseño y usan sus propios contratos.
- **Acceso entre empresas**: solo el rol dedicado del coordinador de outbox
  (`erp_outbox_coordinator`) tiene sobre las tablas de outbox una política permisiva dirigida a ese rol
  (`TO erp_outbox_coordinator`) y grants limitados a esas tablas; nunca `BYPASSRLS`, y el rol de la
  aplicación no cambia. Detalle en `docs/outbox-inbox.md`.
- RLS es defensa en profundidad: no reemplaza la autorización de Identity ni la prevención de
  inyección SQL (consultas parametrizadas siempre).

## 6. Contrato de consumo del adaptador

- La fábrica del adaptador exige el `CompanyScope` para abrir una unidad de trabajo; no existe una
  variante de la API de negocio ejecutable sin ámbito.
- Los métodos de negocio reciben entradas de dominio (sin `companyId`) y devuelven DTOs de negocio
  (sin `companyId`). El filtro por empresa es la política de RLS, no un `where` manual repetido.
- **Un id de otra empresa se comporta como inexistente**: la lectura devuelve el mismo error o vacío
  que un id que no existe, sin revelar que el registro existe en otra empresa. La escritura con un
  `companyId` ajeno se rechaza en la base (`WITH CHECK`).
- **Trabajo de background**: el job lleva su empresa en el trabajo persistido (fila de outbox, tabla
  de tareas), y el host arma el `CompanyScope` desde esa fila; nunca hay un ámbito ambiente o global
  que un job herede.

## 7. Tests obligatorios por adaptador

Cada adaptador `*-postgres` prueba, contra PostgreSQL real y con el rol real de la aplicación (ni
superusuario ni owner), al menos:

1. **Lecturas y escrituras cruzadas denegadas**: dos empresas sembradas; consultar un registro de la
   otra empresa se comporta como inexistente y escribir sobre él no afecta filas.
2. **Sin contexto**: sin fijar `app.company_id`, las lecturas devuelven cero filas y las escrituras
   son rechazadas (deny by default).
3. **Alternancia sobre una misma conexión del pool**: con un pool de una sola conexión, operar A,
   operar B y volver a A; cada operación ve solo su empresa.
4. **Alternancia después de un rollback**: abrir una unidad de trabajo de A que termina en rollback y
   luego abrir B en la misma conexión; B ve solo B, sin residuo del ámbito anterior.
5. **Insert con `company_id` ajeno**: rechazado por `WITH CHECK`.
6. **Relación cruzada entre empresas**: insertar en la empresa A una fila que referencia un padre de
   la empresa B falla por la clave foránea compuesta.
7. **Trabajo de background**: un job con su empresa en la fila procesa y ve solo esa empresa.
8. **Roles**: el rol de la aplicación no es owner de las tablas de negocio y no tiene `BYPASSRLS`
   (verificado contra el catálogo).

## 8. Fuera de alcance

- No define autorización fina ni resolución de la sesión: es de Identity y del host.
- No define cómo se construye el token ni el transporte HTTP.
- No implementa código ni migraciones reales; este documento es el contrato.
