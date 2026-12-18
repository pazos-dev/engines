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
- **`Party`** — entidad inmutable (`readonly`, validar al construir, congelar). Campos mínimos:
  - `id` (`PartyId`), `kind` (`person | company`), `name` (nombre o razón social, no vacío);
  - identificación fiscal: tipo + valor normalizado (forma exacta y por país en `## Abiertos`);
  - domicilio fiscal (uno solo en esta entrega; lista queda abierta);
  - contacto opcional (email y/o teléfono);
  - `roles`: conjunto no vacío de `customer | supplier` (una misma persona o empresa puede tener los
    dos a la vez);
  - `defaultPriceListId`: id opaco opcional; Party no valida que exista en Pricing;
  - `active`: baja lógica; no se borra físicamente un tercero referenciado por documentos.
- **`PartySnapshot`** — lo que consume Billing al emitir: id más nombre, identificación fiscal,
  domicilio y condición fiscal congelados; un cambio posterior del maestro no reescribe documentos
  emitidos.
- **Puertos**: `PartyRepository`.
- **`PartyCommands`** — alta, edición, cambio de roles, activar/desactivar (baja lógica).
- **`PartyQueries`** — por id; búsqueda por nombre e identificación fiscal con paginación por cursor;
  `snapshot(partyId)` y `snapshots(ids)` en lote para documentos.

## Invariantes

- Al menos un rol (`customer` o `supplier`); no se construye una Party sin rol.
- Identificación fiscal normalizada y **no duplicada por empresa** (la normalización concreta se
  cierra en `## Abiertos`); si dos empresas tienen el mismo tercero, cada una tiene su fila bajo su
  `company_id`.
- La baja lógica no libera la identificación para reutilizarla en otra Party de la misma empresa.
- No se borra físicamente una Party referenciada por documentos; el histórico de Billing conserva
  snapshot.
- `defaultPriceListId` es opaco: no se valida contra Pricing ni se consulta otro motor.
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

## Abiertos (cerrar antes de T3.1)

- Forma concreta de la identificación fiscal por país (tipo + valor, normalización; p. ej. CUIT/RUT
  u otro) y su regla de unicidad por empresa.
- Si el domicilio fiscal es uno solo o lista; y qué campos exactos entran en el `PartySnapshot` que
  consume Billing.
- Nomenclatura de roles (`customer | supplier`) y si se modelan como flags o conjunto.
- Confirmar que el alta de Party no tiene idempotencia obligatoria o si se agrega clave en el alta
  (el host puede reintentar).

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5).
