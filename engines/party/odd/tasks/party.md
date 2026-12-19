# Party — motor de terceros

Documento de sesión de la tarea T3 del plan maestro `odd/tasks/erp-modular.md`: motor de terceros
multiempresa en `engines/party`, con paquetes `@pazos-dev/party-core` y `@pazos-dev/party-postgres`.
Estado: plan escrito; el detalle fino se cierra antes de T3.1 (ver `## Abiertos`).

## Cómo retomar

- Tarea **T3** · Specs **S2, S3** · Fase 2 · depende de T2 (`docs/multiempresa.md`,
  `docs/migraciones.md`). No usa Money.
- Superficie de edición: `engines/party/**`.
- Leer este documento completo hasta `## Log`. Ningún motor importa el paquete de otro; ids opacos y
  snapshots resueltos por el host (D1).
- Motor nuevo: seguir `docs/engineering-standard.md` y la forma de `engines/inventory` /
  `engines/identity` (`AGENTS.md`, `README.md`, `packages/core`, `packages/postgres`, `odd/tasks/`).
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: `pnpm check`, `pnpm lint`, `pnpm format:check`.

## Specs

- **S2** — Los maestros comerciales son motores propios desde ahora, no contextos internos de
  Billing: `party` (terceros), `pricing` (precios) y `warranty` (garantías), además de `billing`.
  Decisión del dueño: "Motores separados desde ahora". Cobranzas y pagos: elegidos para después, como
  contexto aparte.

- **S3** — Party: cliente y proveedor son roles de un mismo tercero:
  > "Correcto. Una misma persona o empresa puede ser cliente y proveedor."

## Decisiones heredadas del plan maestro

- **D1** — Monolito modular sobre un pool; `@pazos-dev/party-core` + `@pazos-dev/party-postgres`;
  nunca importa otro motor; referencias por ids opacos y snapshots que entrega el host.
- **D2** — Multiempresa por ámbito de adaptador: `CompanyScope` desde la sesión autenticada, `SET
  LOCAL` por transacción, RLS `ENABLE` + `FORCE` + `WITH CHECK`, `company_id` en toda tabla;
  `companyId` nunca en DTOs de negocio; `actorId` opaco para auditoría.
- **D16** — Superficie exclusiva `engines/party/**`.
- **D17** — Migraciones versionadas `up`/`down`, schema SQL en el repo y tests de aislamiento.

## Modelo y contrato

- **`PartyId`** — value object opaco (string no vacío), como el resto de ids del repo.
- **`FiscalIdentification`** — `{ type: "RUT" | "CI"; value: string }` (Uruguay). `value` normalizado:
  solo dígitos, con ceros a la izquierda hasta la longitud del documento (RUT 12, CI 8), y
  validación de formato y dígito verificador:
  - RUT: 12 dígitos; DV = `11 - (suma % 11)` de los primeros 11 con pesos
    `[4,3,2,9,8,7,6,5,4,3,2]`, con 11 → 0; resto 10 no es un RUT válido. Vector: `211003420017`.
  - CI: 8 dígitos; DV = `10 - (suma % 10)` de los primeros 7 con pesos `[2,9,8,7,6,3,4]`, con 10 → 0.
    Vector: `12345672`.
  Un tipo fuera de `RUT | CI`, un valor no numérico o un DV inválido es `INVALID_FISCAL_ID`.
- **`FiscalAddress`** — `{ line1; line2?; city; region?; postalCode?; country; isPrimary }`;
  `country` es código ISO 3166-1 alpha-2 (`UY` en esta entrega). `Party.addresses` es una lista no vacía
  con exactamente un domicilio principal (`isPrimary: true`).
- **`Party`** — entidad inmutable (`readonly`, validar al construir, congelar). Campos mínimos:
  - `id` (`PartyId`), `kind` (`person | company`), `name` (nombre o razón social, no vacío);
  - `taxId` (`FiscalIdentification`, obligatorio);
  - `addresses` (lista no vacía de `FiscalAddress`, exactamente uno principal);
  - `taxCondition` opcional: código corto de la condición fiscal (p. ej. `responsable-inscripto`,
    `exento`, `consumidor-final`); lo define la configuración fiscal de la empresa y Party no lo
    valida contra el país;
  - contacto opcional (email y/o teléfono);
  - `roles`: conjunto no vacío de `customer | supplier` (lista sin duplicados, con `hasRole`; una
    misma persona o empresa puede tener los dos a la vez);
  - `defaultPriceListId`: id opaco opcional; Party no valida que exista en Pricing;
  - `active`: baja lógica; no se borra físicamente un tercero referenciado por documentos.
- **`PartySnapshot`** — lo que consume Billing al emitir: `{ partyId, kind, name, taxId,
  fiscalAddress (el domicilio principal), taxCondition? }` congelados; un cambio posterior del maestro
  no reescribe documentos emitidos.
- **Puertos**: `PartyRepository`.
- **`PartyCommands`** — alta, edición (datos y lista de domicilios, manteniendo exactamente un
  principal), cambio de roles, activar/desactivar (baja lógica).
- **`PartyQueries`** — por id; búsqueda por nombre e identificación fiscal con paginación por cursor;
  `snapshot(partyId)` y `snapshots(ids)` en lote para documentos.

## Invariantes

- Al menos un rol (`customer` o `supplier`); no se construye una Party sin rol, y la lista de roles
  no tiene duplicados.
- `taxId` obligatorio, validado (tipo `RUT | CI`, formato y dígito verificador) y normalizado; la
  identificación fiscal no se duplica por empresa sobre `(type, value)` normalizado, incluidas las
  Parties inactivas: la baja lógica no libera la identificación. Si dos empresas tienen el mismo
  tercero, cada una tiene su fila bajo su `company_id`.
- `addresses` no vacía y con exactamente un domicilio principal.
- `taxCondition` y `defaultPriceListId` son opacos: no se validan contra otro motor.
- No se borra físicamente una Party referenciada por documentos; el histórico de Billing conserva
  snapshot.
- Lecturas y escrituras aisladas por `company_id` con RLS forzado; el adaptador en memoria replica
  el contrato sin RLS.

## Fuera de alcance

Usuarios, permisos y memberships (Identity); planes SaaS; precios y listas (Pricing); saldo,
crédito, cuenta corriente o cobranzas (Treasury); datos de facturación comercial (Billing); domicilios
múltiples o contactos ilimitados si no salen del pendiente; integraciones bancarias.

## Adaptador Postgres

- Schema `party`, migraciones `NNNN_*.up.sql` / `.down.sql`, tabla `party` con `company_id text not
  null`, índices/únicos que incluyen `company_id` (p. ej. unicidad de identificación fiscal), RLS
  `ENABLE` + `FORCE` con `USING` y `WITH CHECK`.
- Adaptador en memoria y Postgres con paridad de contrato.
- Tests: dominio, contrato memoria, contrato Postgres, aislamiento RLS entre dos empresas sobre
  conexión reutilizada del pool, concurrencia de alta duplicada.

## Tasks

- **T3.1** · S3 · worker · `feat(party): scaffold party engine packages` — `AGENTS.md`,
  `README.md`, `packages/core` y `packages/postgres` (package.json, tsconfigs, barriles, script de
  tests) y `tests/public-api.test.mjs`.
- **T3.2** · S3 · worker · `feat(party): add party aggregate and fiscal snapshot` — `PartyId`,
  `Party`, roles, identificación fiscal, estado activo, `PartySnapshot`, errores nombrados y tests de
  validación e inmutabilidad.
- **T3.3** · S3 · worker · `feat(party): add party commands, queries and memory adapter` — puerto
  `PartyRepository`, adaptador en memoria, `PartyCommands`, `PartyQueries` con cursor y snapshots en
  lote; tests de contrato y de comandos.
- **T3.4** · S3 · worker · `feat(party): persist parties in postgres with rls` — schema `party`,
  migraciones up/down, RLS forzado, índices de búsqueda y unicidad; tests de integración, paridad y
  aislamiento.
- **T3.5** · S3 · worker · `docs(party): document model, ports and snapshot contract` — README con
  modelo, puertos, esquema, errores y contrato de snapshot con Billing; verificación final de gates.

## Abiertos

Ninguno. Cerrados con el dueño el 2026-12-18 (ver `## Log`, L2).

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5).
- **L2** — Decisiones del dueño (2026-12-18): identificación fiscal “Solo Uruguay (RUT/CI)” con
  validación de formato y dígito verificador y unicidad por empresa incluyendo inactivas; domicilios
  como “Lista de domicilios” y el `PartySnapshot` congela “Domicilio principal + condición fiscal”
  (`taxCondition?`); roles como “Conjunto de roles” (`customer | supplier`, sin duplicados); alta de
  Party “No en Party” con clave de idempotencia (el reintento se apoya en la unicidad fiscal y la
  consulta por identificación).
- **L3** — Revisión del dueño de la PR #74 (2026-12-18): P1 base de tests desechable sin leer
  `DATABASE_URL`; P2 contrato `insert`/`update` separado (alta no sobrescribe); P3 `revision` y
  actualización optimista (`PartyStaleError`, `PartyAlreadyExistsError`, patrón de Catalog); P4 filtro
  `role` en la búsqueda; P5 rechazo de documentos todo en cero y de países fuera del catálogo ISO
  asignado (p. ej. `ZZ`); P6 `PostgresPartyRepository.onTransaction(client, scope)` para unirse a la
  transacción compartida del host. Además: orden de cursor por punto de código (`collate "C"`),
  `rollbackLastPartyMigration` seguro sin migraciones y comentario sobre índice/`pg_trgm`.
- **L4** — Segunda revisión del dueño de la PR #74 (2026-12-18): P1 `PartyQueries.byId` devuelve
  `{ party, revision }` y los comandos exigen `expectedRevision` (falla `PartyStaleError` si no
  coincide; un formulario viejo no pisa cambios, `InvalidPartyRevisionError` para revisión inválida);
  P2 `foldPartyName` pliega diacríticos y mayúsculas en ambos adaptadores y Postgres guarda
  `name_folded` (migración `0003_add_name_folded`, backfill Latin-1) con pruebas de paridad con
  `ÁLVARO`, `MUÑOZ` y `PÉREZ`; P3 incluso con `PARTY_TEST_DATABASE_URL` el runner crea una base
  temporal `party_test_*` y solo la usa para los tests (el soporte rechaza URLs ajenas); P4 tests de
  dos actualizaciones simultáneas, dos migradores concurrentes, update entre empresas denegado y
  upgrade desde `0001` con filas existentes verificando datos, revisión y nombre plegado.
