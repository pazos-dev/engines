# Party — motor de terceros

Motor de terceros (`customer` / `supplier`) multiempresa del ERP modular. No usa Money ni conoce
precios, facturación o permisos: recibe `CompanyScope` del host y expone IDs opacos y snapshots para
documentos.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/party-core` | `packages/core` | Dominio `Party`, comandos, consultas, puerto `PartyRepository` y adaptador en memoria |
| `@pazos-dev/party-postgres` | `packages/postgres` | Schema `party`, migraciones versionadas, RLS y repositorio PostgreSQL |

## Modelo

- **`PartyId`**: identificador opaco no vacío emitido por el host.
- **`FiscalIdentification`**: `{ type: "RUT" | "CI"; value }` con normalización y dígito verificador
  de Uruguay.
  - Normalización: quita puntos, guiones y espacios, exige solo dígitos y completa con ceros a la
    izquierda hasta la longitud del documento (RUT 12, CI 8). Un documento todo en ceros (`"0"`,
    `"000000000000"`) se rechaza con `InvalidFiscalIdError`.
  - RUT: `DV = 11 - (suma % 11)` de los primeros 11 dígitos con pesos
    `[4,3,2,9,8,7,6,5,4,3,2]` (11 → 0; resto 10 no es un RUT válido). Vector: `211003420017`.
  - CI: `DV = 10 - (suma % 10)` de los primeros 7 dígitos con pesos `[2,9,8,7,6,3,4]` (10 → 0).
    Vector: `12345672`.
  - El dígito verificador comprueba coherencia matemática, no que el documento esté asignado.
- **`FiscalAddress`**: `{ line1, line2?, city, region?, postalCode?, country, isPrimary }`;
  `country` es un código ISO 3166-1 alpha-2 asignado (catálogo explícito; `ZZ` y rangos reservados se
  rechazan) y se normaliza a mayúsculas (`UY` en esta entrega).
- **`Party`**: entidad inmutable con `id`, `kind` (`person | company`), `name`, `taxId`, `addresses`
  (lista no vacía con exactamente un domicilio principal), `taxCondition?`, `contactEmail?`,
  `contactPhone?`, `roles` (conjunto no vacío de `customer | supplier`, sin duplicados),
  `defaultPriceListId?` opaco y `active` (baja lógica).
- **`PartySnapshot`**: `{ partyId, kind, name, taxId, fiscalAddress, taxCondition? }` congelados al
  momento de la consulta; `fiscalAddress` es el domicilio principal. Contacto, roles y lista de
  precios no viajan al snapshot.

## Puertos y casos de uso

- **`PartyRepository`** (`packages/core/src/application/ports.ts`): `insert(party)` (alta en revisión 1),
  `update(party, expectedRevision)` (reemplaza en `expectedRevision + 1`), `stateOf(id)` (entidad y
  revisión vigente), `findById`, `findByIds`, `search`. Lo implementan `InMemoryPartyRepository` y
  `PostgresPartyRepository`.
  - `insert` rechaza un id existente (`PartyAlreadyExistsError`) o una identificación fiscal duplicada
    en la empresa (`PartyTaxIdTakenError`).
  - `update` rechaza una entidad ausente (`PartyNotFoundError`) o una revisión movida por otro
    escritor (`PartyStaleError`): actualización optimista, sin sobrescribir cambios ajenos.
- **`PartyCommands`**: `create`, `update`, `changeRoles`, `activate`, `deactivate`. Recibe un
  `generateId` inyectado por el host; el alta no tiene clave de idempotencia y el reintento se apoya
  en la unicidad fiscal y la consulta por identificación. Cada mutación lee `stateOf`, construye la
  nueva entidad y llama a `update` con la revisión leída.
- **`PartyQueries`**: `byId`, `search` (filtros `name` por subcadena sin distinguir mayúsculas,
  `taxId` exacto, `role` (`customer` o `supplier`), `includeInactive`, `limit` 1–100 y `cursor` opaco;
  orden por `id` en orden de punto de código, igual que `collate "C"` en Postgres), `snapshot(id)` y
  `snapshots(ids)` en lote (mismo orden que la entrada; un id ausente es `PartyNotFoundError`).

## Errores

| Error | Cuándo |
| --- | --- |
| `InvalidPartyIdError` | `PartyId` no es un string no vacío sin espacios en los extremos |
| `InvalidPartyError` | nombre vacío, `kind`/`active` inválidos, contacto inválido, campos opcionales vacíos |
| `InvalidFiscalIdError` | tipo fuera de `RUT \| CI`, valor no numérico, longitud excedida o dígito verificador inválido |
| `InvalidAddressError` | domicilio sin campos requeridos, país inválido, lista vacía o sin exactamente un principal |
| `InvalidPartyRolesError` | lista de roles vacía, rol desconocido o duplicado |
| `PartyNotFoundError` | consulta o comando sobre un id inexistente o fuera del ámbito de empresa |
| `PartyAlreadyExistsError` | alta con un id de tercero ya usado en la empresa |
| `PartyStaleError` | actualización con una revisión que otro escritor ya movió |
| `PartyTaxIdTakenError` | identificación fiscal duplicada en la empresa (incluye inactivas) |
| `InvalidPartyCursorError` | cursor de paginación mal formado |
| `InvalidPartyQueryError` | `limit` o filtros de búsqueda inválidos |
| `InvalidCompanyScopeError` | el adaptador Postgres se construye sin `companyId` |
| `PartyMigrationError` | migración con nombre inválido, aplicada modificada o ausente |
| `InvalidPartyRowError` | una fila persistida no se puede reconstruir como `Party` |

## Persistencia Postgres

- Schema `party`; tablas `party.party` y `party.schema_migrations`.
- Migraciones en `packages/postgres/migrations/` (`NNNN_nombre.up.sql` / `.down.sql`); las aplica
  `runPartyMigrations(pool)` con bloqueo consultivo, verificación de checksum por archivo y una
  transacción por migración. `rollbackLastPartyMigration(pool)` revierte la última (desarrollo/tests).
- `party.party`: `company_id text not null`, PK `(company_id, id)`, único
  `party_tax_id_unique (company_id, tax_id_type, tax_id_value)`, `revision integer not null default 1`,
  índice `(company_id, lower(name))` (cubre igualdad y prefijos; la búsqueda por subcadena con `strpos`
  no lo aprovecha, evaluar `pg_trgm` si el volumen lo justifica), `addresses` y `roles` como `jsonb`.
- RLS `ENABLE` + `FORCE` con política `tenant_isolation` (`USING` y `WITH CHECK` contra
  `current_setting('app.company_id', true)`).
- `PostgresPartyRepository(pool, { companyId })`: el pool se comparte; cada método abre una
  transacción, fija `select set_config('app.company_id', $1, true)` y la cierra con commit/rollback.
  `insert` usa `INSERT` (id duplicado → `PartyAlreadyExistsError`), `update` usa
  `UPDATE ... WHERE id = $1 AND revision = $2` y suma la revisión (0 filas → `PartyStaleError` o
  `PartyNotFoundError` según exista la fila). El rol de la aplicación no es dueño de las tablas ni
  tiene `BYPASSRLS`; las migraciones corren con el rol dueño.
- **Transacción compartida con el host**: `PostgresPartyRepository.onTransaction(client, { companyId })`
  devuelve el repositorio atado a una conexión con transacción abierta por el host. No hace
  `BEGIN`/`COMMIT` ni fija `app.company_id`; exige que la transacción ya tenga el ámbito de la empresa
  (si `current_setting('app.company_id', true)` no coincide, falla con `InvalidCompanyScopeError`) y
  participa del commit/rollback del host igual que los demás adaptadores (D5/D17).
- La unicidad fiscal es por empresa: dos empresas pueden tener el mismo tercero con la misma
  identificación, cada una bajo su `company_id`.

## Contrato con Billing

Billing no importa `@pazos-dev/party-core` para documentos históricos: recibe del host el
`PartySnapshot` congelado al emitir y lo persiste junto al comprobante. Un cambio posterior del
tercero (nombre, domicilio, identificación o condición fiscal) no reescribe documentos ya emitidos.
`Party` no conoce documentos ni tiene borrado físico: la baja es lógica y la identificación fiscal
sigue reservada en la empresa.

## Tests y gates

```bash
pnpm check          # build, typecheck y tests de todos los motores
pnpm lint           # oxlint
pnpm format:check   # prettier
```

Los tests de Postgres usan `PARTY_TEST_DATABASE_URL` solo si se define explícitamente; nunca leen
`DATABASE_URL` ni otra conexión de la aplicación. `scripts/run-tests.mjs` levanta un cluster
Postgres descartable en `tmpdir` con un puerto libre, corre la suite contra él y lo apaga y borra al
terminar; con `NODE_ENV=production` el runner se niega a arrancar. Cada archivo parte el schema
`party` desde cero con las mismas migraciones del paquete, crea el rol `party_app` y prueba con ese
rol real la paridad con memoria, la unicidad concurrente, las revisiones optimistas, la transacción
compartida y el aislamiento RLS.

## Plan y especificaciones

- Plan de la tarea: [`odd/tasks/party.md`](odd/tasks/party.md) (specs S2 y S3 del plan maestro).
- Contratos transversales: [`docs/multiempresa.md`](../../docs/multiempresa.md),
  [`docs/migraciones.md`](../../docs/migraciones.md).
- Estándar de ingeniería: [`docs/engineering-standard.md`](../../docs/engineering-standard.md).
