# Warranty — guía del integrador (T10.15)

Esta guía describe cómo un host autorizado instancia y consume Warranty sin importar piezas
internas. Warranty no autentica, no autoriza, no habla con un broker y no ejecuta reparaciones,
stock, dinero, impuestos, facturas ni reembolsos: el host resuelve identidad/permisos, referencias
externas, Documents, WorkOrder, Billing e Inventory. El contrato de hechos y traducciones entre
motores vive en [`host-adapter.md`](host-adapter.md) y el protocolo transversal de mensajes en
[`../../docs/outbox-inbox.md`](../../docs/outbox-inbox.md).

## Composición de la fachada

La superficie pública de `@pazos-dev/warranty-core` es una única fachada instanciable,
`Warranty` / `createWarrantyEngine(options)`, con DTOs, puertos públicos, eventos y errores. Las
entidades de dominio, reglas, comandos, queries, mappers, stores y adaptadores internos no se
exportan desde la raíz del paquete (`exports` expone `"."` y el subpath técnico `"./internal"`
sólo para el adaptador PostgreSQL hermano y tests del monorepo). El barrel `@pazos-dev/warranty-core/internal`
es interno y no debe importarse desde un host ni considerarse contrato público.

### Core + adaptador en memoria para tests del monorepo

El adaptador en memoria es un fake funcional transaccional, aislado por `CompanyScope`, pensado
para tests internos y paridad; no es un adaptador de producción. Como no está en la superficie
pública, los tests del monorepo lo toman del barrel interno relativo:

```ts
import { CompanyScope, createWarrantyEngine } from "@pazos-dev/warranty-core";
// Sólo dentro del monorepo/tests: el adaptador en memoria no es API pública publicada.
import { InMemoryWarrantyPolicyStore } from "@pazos-dev/warranty-core/internal";

const scope = new CompanyScope("company-a", "actor-host");
const store = new InMemoryWarrantyPolicyStore(scope);
const warranty = createWarrantyEngine({
  store,
  clock: { now: () => new Date() },
  idGenerator: { newId: () => crypto.randomUUID() },
});
```

El host autorizado construye un `CompanyScope` por empresa (y actor cuando corresponda) y un store
por ámbito; no comparte un scope singleton entre empresas ni permite que el cliente elija
`companyId` por body/query/header. Para producción se usa el adaptador PostgreSQL o un store propio
que implemente los puertos públicos (`WarrantyEngineStore`).

### Core + PostgreSQL real

```ts
import { Pool } from "pg";
import { CompanyScope, createWarrantyEngine } from "@pazos-dev/warranty-core";
import { PostgresWarrantyPolicyStore, runWarrantyMigrations } from "@pazos-dev/warranty-postgres";

await runWarrantyMigrations(adminPool); // operación de despliegue, no por request
const pool = new Pool({ connectionString: process.env.WARRANTY_DATABASE_URL });

// Por operación/request, después de autenticar y autorizar la empresa:
const scope = CompanyScope.from({ companyId: authorizedCompanyId, actorId: actorId });
const store = new PostgresWarrantyPolicyStore(pool, scope); // el pool se comparte; el scope no
const warranty = createWarrantyEngine({
  store,
  clock: { now: () => new Date() },
  idGenerator: { newId: () => crypto.randomUUID() },
});
```

Cada método de comando de la fachada delega en comandos que corren dentro de
`store.run(store.scope, work)`; cada método de lectura (fachada, `PolicyQueries`/`GrantQueries`/
`ClaimQueries` y read models paginados) corre dentro de `store.withReadSnapshot(work)`. En PostgreSQL
la unidad de trabajo de escritura abre una transacción con `BEGIN` por defecto (READ COMMITTED),
la instantánea de lectura abre `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;`, ambas fijan
`app.company_id` con `set_config(..., true)` de forma transaccion-local y liberan el cliente al
terminar; una transacción anidada con el mismo ámbito se une a la exterior y un scope distinto se
rechaza con `WarrantyCompanyScopeMismatchError`. El host debe crear el store con el `CompanyScope`
ya autorizado y no reutilizarlo entre empresas.

La fachada valida al construirse que el `store` exista, tenga un `CompanyScope` válido, método
`run`, repositorios y `readModels`, y que `clock.now()` e `idGenerator.newId()` sean funciones;
`withReadSnapshot`, si está presente, debe ser una función (los stores de compatibilidad sin él
siguen usando `run`). Una configuración inválida falla con `TypeError` antes de abrir
transacciones.

### Consistencia de lecturas concurrentes

- En PostgreSQL, las lecturas de la fachada y los read models usan una instantánea de solo lectura
  con el SQL exacto `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;` (sin parámetros) por cada
  `withReadSnapshot`. Todos los datasets de una lectura multi-dataset (grants, ciclo de vida,
  slices, reservas, ejecuciones, reclamos, historial y cobertura) se resuelven con la misma foto.
- Las escrituras (`store.run` y comandos) conservan el `BEGIN` por defecto (READ COMMITTED) sin
  cambios; no se debe envolver lecturas de la fachada dentro de una UoW de escritura.
- Una instantánea de lectura anidada dentro de otra del mismo ámbito se une a la exterior, igual
  que las llamadas anidadas de fachada/queries/read models. Una lectura con snapshot dentro de una
  transacción de escritura falla con `WarrantyPostgresError` `ReadSnapshotConflictError` (no se
  degrada en silencio a READ COMMITTED); una escritura (`run`/comando) dentro de una instantánea de
  solo lectura falla con `WarrantyPostgresError` `WriteInReadSnapshotError`.
- Para que varias llamadas o páginas compartan una única foto, el host debe envolverlas en
  `store.withReadSnapshot(async () => { ... })`; cada llamada individual de la fachada ya usa su
  propia instantánea. El snapshot retiene una conexión y `xmin`/vacuum mientras esté abierto: mantener
  páginas y solicitudes acotadas y no esperar I/O externo ni trabajo del host dentro de él.
- El adaptador en memoria implementa `withReadSnapshot` como operación serializada transparente que
  preserva su comportamiento transaccional; los fakes de compatibilidad sin el método caen a `run`.

### Errores de consistencia

| Error (`WarrantyPostgresError`) | Cuándo                                                                                                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ReadSnapshotConflictError`     | Una lectura que requiere instantánea REPEATABLE READ READ ONLY se ejecuta dentro de una transacción de escritura (`store.run`/comando). No se une a READ COMMITTED. |
| `WriteInReadSnapshotError`      | Un `store.run`/comando intenta escribir dentro de una instantánea de solo lectura.                                                                                  |

### DI explícita

- `store`: persistencia + `UnitOfWork` + scope autorizado; también expone repositorios de puertos
  públicos e `inbox`/`outbox` para el host/coordinador.
- `clock.now()`: reloj inyectado para sellar `recordedAt`/instantes por defecto; el dominio nunca
  lee el reloj del sistema.
- `idGenerator.newId()`: identificadores opacos (nunca se normalizan).
- El host puede pasar valores explícitos (`id`, `recordedAt`, `actorId`, `idempotencyKey`) cuando
  el comando lo permita; los fingerprints y replays usan los datos semánticos.

## Grupos y métodos públicos de la fachada

La superficie es explícita por responsabilidad, sin bus genérico ni setters:

| Grupo                  | Comandos                                                                                                                                                                                                                                                | Consultas                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `warranty.policies`    | `createPolicy`, `revisePolicy`, `activatePolicy`, `deactivatePolicy`, `createPolicySnapshot`                                                                                                                                                            | `getPolicy`, `listPolicies` (paginado), `getApplicablePolicies` (paginado), `getPolicySnapshot`                                                                                                                                                                                                                                       |
| `warranty.assignments` | `assignPolicy`, `assignPoliciesBulk`, `activateAssignment`, `deactivateAssignment`                                                                                                                                                                      | —                                                                                                                                                                                                                                                                                                                                     |
| `warranty.grants`      | `registerGrant`, `registerManualGrant`, `registerCustomGrant`, `importGrant`, `addEvidence`, `removeEvidence`, `activateGrant`, `activateFromInvoiceFact`, `activateFromActivationFact`, `correctGrantDates`, `cancelGrant`                             | `getGrant`, `getCoverage`, `listGrants` (paginado), `listCoverage` (paginado), `listExpiringGrants` (paginado), `findGrantsByUnit`, `findGrantsByPhysicalReference`                                                                                                                                                                   |
| `warranty.claims`      | `openClaim`, `startClaimReview`, `approveClaim`, `rejectClaim`, `startExecution`, `cancelClaim`, `confirmExecution`, `confirmReplacement`, `reviseResolution`, `addClaimEvidence` (alias `addEvidence`), `removeClaimEvidence` (alias `removeEvidence`) | `getClaim`, `listClaims` (paginado), `getResolution`, `listResolutionRevisions`, `getClaimExecutions`, `getCoverageTransfer`, `listCoverageTransfersByGrant`/`listTransfersByGrant`/`getCoverageTransfers`, `listCoverageTransfersByClaim`/`listTransfersByClaim`, `getClaimHistory`, `getReplacementHistory({ grantId \| claimId })` |
| `warranty.facts`       | `consumeBillingFact(envelope)`                                                                                                                                                                                                                          | —                                                                                                                                                                                                                                                                                                                                     |

`findGrantsByUnit` y `findGrantsByPhysicalReference` devuelven arrays deterministas ordenados por
`id` con collation bytewise/C; no están paginados. El resto de los listados de la fachada usan el
contrato de página de la sección siguiente. `getReplacementHistory` acepta exactamente uno de
`grantId` o `claimId` y delega en las transferencias por grant fuente o por claim.

Los eventos públicos (`warranty.grant-registered/activated/cancelled`,
`warranty.coverage-transferred/terminated`, `warranty.claim-opened/approved/rejected/cancelled/resolved`,
`warranty.resolution-revised`, `warranty.execution-confirmed`), sus builders y helpers de payload
se exportan desde la raíz junto con el decoder `decodeBillingWarrantyGrantRequested`. El host
persiste/entrega eventos con `store.outbox` y el protocolo de
[`../../docs/outbox-inbox.md`](../../docs/outbox-inbox.md); Warranty nunca invoca otro motor.

## Contrato de DTOs

- Fechas e instantes: ISO UTC (`YYYY-MM-DDTHH:mm:ss.sssZ`) en strings.
- Cantidades y saldos: decimales exactos como strings (`"2.50"`, `"0"`); nunca `number` flotante.
- Identificadores: strings opacos, sin normalizar ni recortar; pueden contener caracteres Unicode
  o `:`.
- Estados y catálogos: literales de unión (`issued`, `received`, `pending`, `active`, `expired`,
  `cancelled`, `terminated`, `replaced`, `open`, `inReview`, `approved`, `inExecution`, `resolved`,
  `rejected`, etc.).
- **Sin `companyId`**: la empresa vive en `CompanyScope`/RLS y en las filas persistidas, nunca en
  DTOs de entrada ni salida. Los DTOs son objetos planos (sin prototipos de entidad ni métodos), con
  campos opcionales omitidos cuando no aplican.
- Los DTOs de lectura (`PolicyDto`, `GrantDto`, `GrantCoverageDto`, `ClaimDto`,
  `ApplicablePolicyDto`) no exponen tablas ni filas SQL.

## Filtros, paginación y cursor

Todas las consultas paginadas reciben `{ ...filtros, page?: { cursor?, limit?, total? } }` y
devuelven `CursorPage<T>`:

```ts
interface PageRequest {
  cursor?: string; // cursor opaco base64url v1; se rechaza si está vacío o alterado
  limit?: number; // entero 1..100; por omisión 50
  total?: boolean; // opt-in; por omisión false y no se ejecuta conteo
}
interface CursorPage<T> {
  items: readonly T[];
  nextCursor?: string; // presente sólo si hay más filas (fetch limit+1)
  total?: number; // presente sólo con total: true
}
```

- Orden keyset estable: `policies`/`applicable-policies` por `id`; `grants`, `coverage` y
  `expiring-grants` por `(recordedAt, id)`; `claims` por `(openedAt, id)`. El desempate de IDs usa
  comparación bytewise UTF-8 equivalente a `COLLATE "C"` de PostgreSQL, tanto en memoria como en
  PostgreSQL.
- El cursor v1 incluye versión, colección, huella del filtro normalizado y del ámbito autorizado
  (`companyId` del `CompanyScope`, nunca tomado de la entrada/DTO), claves de orden e `id` final,
  en base64url con checksum SHA-256. Es opaco y no se debe parsear; está atado a empresa,
  colección, filtro y orden, y no es portable entre empresas. Un cursor alterado, de otra
  colección, de otro orden, emitido para otro filtro o usado en otra empresa falla con
  `PaginationError` (`InvalidPageCursorError`, código `INVALID_PAGE_CURSOR`). Límite no entero,
  `0`, negativo o `> 100` falla con `InvalidPageLimitError` (`INVALID_PAGE_LIMIT`); `page` mal
  formado o `total` no booleano falla con `InvalidPageRequestError`
  (`INVALID_PAGE_REQUEST`). Un rechazo no modifica datos ni consume estado.
- `total: true` es opt-in y agrega el conteo total del filtro (independiente del cursor); dentro de
  una misma instantánea de lectura el total y la página comparten la misma foto. Llamadas separadas
  a la fachada abren cada una su propia instantánea; para recorrer varias páginas sin duplicados ni
  huecos bajo escrituras concurrentes se usa `store.withReadSnapshot` alrededor de todo el recorrido
  (y `nextCursor` hasta que no exista).
- Filtros por colección:
  - `listPolicies`: `direction`, `activeOnly`, `sellableId`.
  - `getApplicablePolicies`: `direction`, `sellableId`, `counterpartyId?` (general o del tercero;
    sin tercero devuelve sólo asignaciones generales).
  - `listGrants`: `direction`, `sellableId`, `counterpartyId`, `unitId`, `origin`,
    `sourceDocumentId`, `physicalReference: {type, value}`, `status` + `at` (obligatorio con
    `status`).
  - `listCoverage`: los filtros de búsqueda de `listGrants`, más `status?` y `at` obligatorio.
  - `listExpiringGrants`: filtros de búsqueda de grants más `from`, `to` y `at` obligatorios;
    `from <= to`.
  - `listClaims`: `grantId`, `status`, `counterpartyId`, `openedAtFrom`, `openedAtTo`,
    `relatedClaimId`.

En `listExpiringGrants`, `at` es obligatorio y es el instante con el que se evalúa la vigencia y el
saldo (`reserved`/`available` incluye las reservas activas en ese instante); no se infiere un
instante por defecto. El llamador debe pasar el mismo `at` en todas las páginas: la huella del
cursor incluye el filtro normalizado con `at`, así que reutilizarlo con otro `at` falla con
`InvalidPageCursorError`. La falta de `at` falla con `GrantApplicationError`
(`InvalidGrantQueryError`) sin modificar estado.

### Límites de rendimiento de read models (medición T10.16)

Los read models de PostgreSQL empujan a SQL los filtros seguros (`direction`, `sellableId`,
`counterpartyId`, `unitId`, `origin`, `sourceDocumentId`, `physicalReference`, `status` de claims y
el cursor keyset de `recordedAt`/`id` o `openedAt`/`id`). Los listados con estado derivado
(`listGrants` con `status`, `listCoverage` con `status` y `listExpiringGrants`) recorren los grants
elegibles en chunks de 250 filas y evalúan estado/vigencia/reservas con la misma proyección de
dominio que memoria, sin duplicar reglas de negocio en SQL. `total: true` es opt-in y puede volver a
recorrer el conjunto en cada página.

T10.16 agregó la migración forward `0017_read_model_cursor_indexes` con índices de orden/cursor
(`grants_recorded_cursor_idx`, `grants_direction_recorded_cursor_idx`, `claims_opened_cursor_idx`,
con `id COLLATE "C"` para alinear el `ORDER BY` bytewise) tras observar en el smoke de `EXPLAIN
ANALYZE` que el scan por chunks y el cursor de claims ordenaban el conjunto completo; la captura
reproducible y los comandos para datasets 10k/100k/1M viven en [`bench/README.md`](../bench/README.md)
y la evidencia final/pendientes en [`readiness.md`](readiness.md). Las reglas de `status` y vigencia
siguen en la proyección de dominio por chunks, sin duplicarse en SQL, y `total: true` continúa siendo
opt-in con posible rescan por página.

Los errores de filtro reutilizan los errores de aplicación existentes
(`PolicyApplicationError`, `GrantApplicationError`, `ClaimApplicationError`) con nombres
`Invalid*QueryError`; los errores de página usan `PaginationError`.

## Permisos del host (matriz orientativa)

El host **autentica** al usuario/servicio, resuelve la empresa y **autoriza** el permiso de negocio
antes de llamar a la fachada. Warranty no implementa RBAC, planes, ACL, membership ni cuotas;
tampoco acepta `companyId` en DTOs. El `CompanyScope` (empresa + actor de servicio/usuario) se
construye desde esa autenticación y viaja sólo al store/UoW.

| Operación / grupo                                                                                                                                                    | Permiso mínimo sugerido del host                                       | Notas de autorización y auditoría                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `policies.getPolicy`, `getPolicySnapshot`, `listPolicies`, `getApplicablePolicies`                                                                                   | `warranty.policy.read`                                                 | Acotado a la empresa autorizada; snapshots históricos son inmutables.                                                                                                                                                     |
| `policies.createPolicy`, `revisePolicy`, `activatePolicy`, `deactivatePolicy`, `createPolicySnapshot`                                                                | `warranty.policy.write`                                                | Snapshot custom requiere actor/motivo en el alta de grant; el host decide planes/catálogo.                                                                                                                                |
| `assignments.*`                                                                                                                                                      | `warranty.assignment.write`                                            | El host resuelve categorías/herencia de Catalog; Warranty sólo guarda sellable/tercero opacos.                                                                                                                            |
| `grants.getGrant`, `getCoverage`, `listGrants`, `listCoverage`, `listExpiringGrants`, `findGrantsBy*`                                                                | `warranty.grant.read`                                                  | DTOs sin `companyId`; filtros por referencias opacas.                                                                                                                                                                     |
| `grants.registerGrant`, `registerManualGrant`, `registerCustomGrant`, `importGrant`                                                                                  | `warranty.grant.write`                                                 | `actorId` obligatorio en manual/custom/import; reclamar `sourceFact`/referencia comercial autorizada.                                                                                                                     |
| `grants.addEvidence`, `removeEvidence`                                                                                                                               | `warranty.grant.write` + acceso a Documents                            | El host valida tenencia/permiso del `documentId` antes de llamar; Warranty no lee binarios.                                                                                                                               |
| `grants.activateGrant`, `activateFrom*Fact`, `correctGrantDates`, `cancelGrant`                                                                                      | `warranty.grant.write`                                                 | `actorId`/motivo obligatorios en corrección/anulación y activaciones manuales; hechos idempotentes.                                                                                                                       |
| `claims.get*`, `listClaims`, `getClaimHistory`, `getReplacementHistory`                                                                                              | `warranty.claim.read`                                                  | Historial y transferencias acotados por empresa.                                                                                                                                                                          |
| `claims.openClaim`, `startClaimReview`, `approveClaim`, `rejectClaim`, `startExecution`, `cancelClaim`, `reviseResolution`, `confirmExecution`, `confirmReplacement` | `warranty.claim.write` (+ `warranty.execution.confirm` para confirmar) | `actorId` obligatorio en comandos auditados; `externalAuthorization` opaco lo valida el host para aperturas tardías o contraparte distinta; referencia de ejecución/reemplazo autorizada por WorkOrder/Billing/Documents. |
| `claims.addClaimEvidence`/`addEvidence`, `removeClaimEvidence`/`removeEvidence`                                                                                      | `warranty.claim.write` + acceso a Documents                            | El host valida tenencia del documento y conserva el binario; retiro con actor/motivo.                                                                                                                                     |
| `facts.consumeBillingFact`                                                                                                                                           | `warranty.fact.consume` (consumidor `warranty` por empresa)            | El host enruta el tema, valida `companyId` contra el scope y reintenta sólo errores `pending`; `WarrantyIntegrationError` clasifica `pending`/`permanent`.                                                                |
| `store.outbox.*` (worker/coordinador)                                                                                                                                | rol `erp_outbox_coordinator` o permiso de entrega                      | Grants sólo sobre `warranty.outbox_message`/`outbox_delivery`; sin `BYPASSRLS`; el host decide consumidores y reintentos.                                                                                                 |
| `store.inbox`                                                                                                                                                        | permiso del consumidor                                                 | Inbox durable por `(producer, consumer, messageId)`; no confiar sólo en TTL.                                                                                                                                              |

Reglas adicionales:

- El actor de servicio debe ser explícito para comandos auditados (`actorId` en entradas de
  comandos y correcciones/evidencia; el `CompanyScope.actorId` es contexto de host, no reemplaza el
  actor auditado que exige el comando).
- `externalAuthorization` es un dato opaco `{reference, reason, evidenceDocumentId}` que el host
  emite tras validar la excepción legal/operativa (reclamo tardío, contraparte distinta); Warranty
  no valida identidad ni documentos, sólo su forma y auditoría.
- `EvidenceReference.documentId` y las referencias de ejecución/reemplazo son opacas: el host debe
  verificar que pertenecen a la empresa y que el usuario tiene acceso antes de llamar.
- Warranty no es dueño de planes, suscripciones, ACL, usuarios, categorías, precios ni documentos;
  esas decisiones viven en el host/Catalog/Identity/Documents.

## Taxonomía de errores y mapeo a HTTP

Los errores de negocio heredan de `DomainError`/`ApplicationError` y tienen `name` estable por
concepto. El host debe mapear por clase/nombre/código, no por mensaje. Sugerencia de mapeo:

| Familia / ejemplos (`name`)                                                                                                                                                                                                                                                                                                                                             | HTTP sugerido                                                             | Cuándo                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Invalid*CommandError`, `Invalid*QueryError`, `Invalid*Error` de dominio (`InvalidPolicyNameError`, `InvalidTermLengthError`, `InvalidGrantSubjectError`, `InvalidQuantityError`, `InvalidPhysicalReferenceError`, `DirectionError`, `CompanyScopeError`)                                                                                                               | 400 Bad Request                                                           | Entrada inválida o invariante de forma; no modifica estado.                                                                                        |
| `InvalidPageLimitError`, `InvalidPageCursorError`, `InvalidPageRequestError` (`PaginationError`)                                                                                                                                                                                                                                                                        | 400 Bad Request                                                           | `page`, cursor o límite inválidos/alterados; no modifica estado.                                                                                   |
| `*NotFoundError` (`PolicyNotFoundError`, `GrantNotFoundError`, `ClaimNotFoundError`, `AssignmentNotFoundError`, `OutboxMessageNotFoundError`)                                                                                                                                                                                                                           | 404 Not Found                                                             | Recurso inexistente en la empresa del scope (o RLS lo oculta).                                                                                     |
| `PolicyVersionConflictError`, `ClaimVersionConflictError`, `PolicySnapshotConflictError`, `AssignmentAlreadyExistsError`, `ClaimAlreadyExistsError`, `GrantIdAlreadyExistsError`, `ExecutionFactConflictError`, `ExecutionReferenceConflictError`, `CoverageTransfer*ConflictError`, `ClaimReplacement*ConflictError`, `Invalid*State`/`*NotAllowedError` de transición | 409 Conflict                                                              | Conflicto de versión/estado/unicidad o transición no permitida en el estado actual.                                                                |
| `IdempotencyError` con código `IDEMPOTENCY_KEY_CONFLICT`                                                                                                                                                                                                                                                                                                                | 409 Conflict                                                              | Misma clave idempotente con fingerprint semántico distinto.                                                                                        |
| `IdempotencyError` con `IDEMPOTENCY_IN_PROGRESS` / `IDEMPOTENCY_RECORD_INCOMPLETE`                                                                                                                                                                                                                                                                                      | 409 o 503 reintentable                                                    | Concurrencia de la misma clave o registro incompleto; el host puede reintentar con la misma clave.                                                 |
| `PolicyInactiveError`, `GrantCancelledError`, `ClaimGrantNotActiveError`, `ClaimGrantCancelledError`, `ClaimCounterpartyMismatchError`, `ClaimExternalAuthorizationRequiredError`, `ClaimInsufficientCoverageError`, `ClaimResolution*Error`, `ClaimExecution*Error`, `CoverageTransfer*Error`, `Execution*Error`, `Resolution*Error`                                   | 422 Unprocessable Entity (o 409 si el host prefiere conflicto de negocio) | Regla de negocio/vigencia/cobertura/contrato de ejecución; no modifica estado.                                                                     |
| `WarrantyIntegrationError` `classification: "permanent"` (tema/versión/eventKind/envelope/payload/snapshot inválido, `companyMismatch`)                                                                                                                                                                                                                                 | 400/422 (o dead-letter)                                                   | Contrato inválido o ámbito incorrecto; no reintentar.                                                                                              |
| `WarrantyIntegrationError` `classification: "pending"` (`WarrantyFactSellablePendingError`, `WarrantyFactSnapshotPendingError`, `WarrantyFactGrantPendingError`)                                                                                                                                                                                                        | 409/422 con reintento o 503                                               | Dependencia del host aún no resoluble; rollback y reintento posterior.                                                                             |
| `OutboxError` (`INVALID_OUTBOX_*`, `OUTBOX_DUPLICATE_MESSAGE`, `OUTBOX_MESSAGE_NOT_FOUND`)                                                                                                                                                                                                                                                                              | 400/404/409 según código                                                  | Uso incorrecto del protocolo por el host/worker.                                                                                                   |
| `WarrantyPostgresError` `InvalidCompanyScopeError` / `InvalidWarrantyRowError` / `WarrantyMigrationError`                                                                                                                                                                                                                                                               | 500/503 de infraestructura                                                | Configuración, fila corrupta o migración; no exponer detalle sensible al cliente.                                                                  |
| `WarrantyPostgresError` `ReadSnapshotConflictError` / `WriteInReadSnapshotError`                                                                                                                                                                                                                                                                                        | 500 / error de programación del host                                      | Lectura con snapshot dentro de UoW de escritura o escritura dentro de snapshot de solo lectura; corregir el uso de `store.run`/`withReadSnapshot`. |
| `WarrantyCompanyScopeMismatchError`                                                                                                                                                                                                                                                                                                                                     | 403 Forbidden                                                             | El scope de la invocación no coincide con el store (defensa en profundidad).                                                                       |

El host no debe reintentar comandos con payload distinto usando la misma clave, ni re-ejecutar
acciones físicas/monetarias a ciegas: consulte el estado (`getClaim`, `getCoverage`,
`getClaimExecutions`) y respete las claves idempotentes estables. Ver
[`../../docs/idempotencia.md`](../../docs/idempotencia.md).

## Esquema y estabilidad (PostgreSQL)

El adaptador publica el esquema `warranty` y sus migraciones `NNNN_nombre.{up,down}.sql` con libro
`warranty.schema_migrations` (checksum SHA-256, bloqueo consultivo, transacción por migración):

| Rango         | Contenido principal                                                                                                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0001`–`0004` | `policies`, `policy_assignments`, `policy_snapshots`; `grants`, `grant_evidence`, `idempotency_keys`; endurecimiento de constraints/índice único parcial de hecho de origen.                                                   |
| `0005`–`0009` | Hechos append-only de ciclo de vida (`grant_activations`, `grant_date_corrections`, `grant_cancellations`); slices de factura (`grant_invoice_slices`); inbox (`inbox_message`); outbox (`outbox_message`, `outbox_delivery`). |
| `0010`–`0012` | `claims`, `claim_transitions`, `claim_evidence`; `claim_resolutions`, revisiones/líneas y `grant_coverage_reservations`; `claim_executions`.                                                                                   |
| `0013`–`0016` | Baseline de reservas; `claim_coverage_transfers`, `replacement_provenance`; cobertura efectiva de sucesoras; identidad de ejecución por `executionId` y unicidad parcial de referencias.                                       |
| `0017`        | Índices de orden/cursor para read models (`grants` por `recorded_at,id` y `direction,recorded_at,id`; `claims` por `opened_at,id`, con `id COLLATE "C"`), con `down` seguro que sólo elimina esos índices.                     |

Todas las tablas de negocio tienen `company_id text not null`, PK/unique/FK compuestas por
empresa, checks/triggers de inmutabilidad y RLS `ENABLE` + `FORCE` con política `tenant_isolation`
contra `current_setting('app.company_id', true)`. El rol de aplicación no debe ser propietario ni
tener `BYPASSRLS`; sin `app.company_id` fijado por transacción la lectura/escritura queda denegada
por defecto. La política/rol condicional `erp_outbox_coordinator` sólo habilita acceso de
lectura/escritura a las tablas de outbox sin `BYPASSRLS`. Las migraciones `0001`–`0017` son
inmutables y se aplican en orden; los cambios futuros agregan migraciones nuevas sin editar las
anteriores. El `down` de cada migración elimina sólo lo agregado por ella y no usa `DROP SCHEMA`
(la de `0016` falla explícitamente si no puede restaurar la unicidad previa sin perder filas).

El store PostgreSQL y sus read models corren dentro de una instantánea de lectura
(`session.readSnapshot` con `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;`) y de
`session.withCompany` (RLS activa), y proyectan DTOs directamente desde SQL parametrizado sin
rehidratar agregados ni consultar por fila (N+1). `getApplicablePolicies` y `listClaims` usan
JOIN/proyección; `listGrants`/`listCoverage` proyectan filas y hechos en lotes por página para
evaluar estado derivado con paridad respecto del adaptador en memoria.

## Superficie pública exportada

`@pazos-dev/warranty-core` exporta en runtime sólo:

- Fachada: `Warranty`, `createWarrantyEngine`.
- Ámbito: `CompanyScope` (valor) y tipos `CompanyScopeProps`/`CompanyScopeJSON`.
- Paginación/read models: `PAGE_DEFAULT_LIMIT`, `PAGE_MAX_LIMIT`, `PaginationError` y tipos de
  filtros/páginas/DTOs (`ListPoliciesQuery`, `ApplicablePoliciesQuery`, `ListGrantsQuery`,
  `ListCoverageQuery`, `ListExpiringGrantsQuery`, `ListClaimsQuery`, `ReplacementHistoryQuery`,
  `PageRequest`, `CursorPage`, `WarrantyReadModel`, `WarrantyEngineStore`, DTOs de comandos y
  consultas).
- Errores de dominio/aplicación: `DomainError`, `ApplicationError`, `PolicyError`,
  `AssignmentError`, `GrantError`, `ClaimError`, `EvidenceError`, `CoverageError`,
  `CoverageTransferError`, `ExecutionError`, `ResolutionError`, errores de identificadores,
  `DirectionError`, `PhysicalReferenceError`, `QuantityError`, `TermError`, `CompanyScopeError`,
  `PolicyApplicationError`, `AssignmentApplicationError`, `GrantApplicationError`,
  `ClaimApplicationError`, `IdempotencyError`, `OutboxError`, `WarrantyIntegrationError`,
  `PaginationError`.
- Catálogos literales y tipos: `DIRECTIONS`, `POLICY_STARTS_ON`, `REPLACEMENT_POLICIES`,
  `TRACKING_MODES`, `POLICY_SNAPSHOT_SCHEMA_VERSION`, `GRANT_ORIGINS`, `GRANT_STATUSES`,
  `HISTORICAL_GRANT_STATES`, `CLAIM_STATUSES`, `CLAIM_TERMINAL_STATUSES`, `CLAIM_TRANSITIONS`,
  `RESOLUTION_LINE_KINDS`, `RESOLUTION_EFFECTS`, `EVIDENCE_KINDS`, `RESERVATION_STATUSES`,
  `EXECUTION_REFERENCE_CONTRACTS`.
- Eventos y contrato Billing: temas, builders y helpers de payload de grants, coberturas, reclamos,
  resoluciones y ejecuciones; `BILLING_WARRANTY_EVENT_KINDS`,
  `BILLING_WARRANTY_GRANT_REQUESTED_TOPIC`, `BILLING_WARRANTY_PAYLOAD_VERSION`,
  `decodeBillingWarrantyGrantRequested`.

No se exportan entidades (`WarrantyPolicy`, `WarrantyGrant`, `WarrantyClaim`, etc.), reglas,
comandos/queries, `InMemoryWarrantyPolicyStore`, mappers (`grantCoverageToDto`,
`resolveCoverageState`), helpers internos ni clases de implementación. Los tipos DTO y puertos
públicos se exportan como `export type` y no aparecen como claves de runtime. Un test de API fija
la lista exacta de claves de runtime.

`@pazos-dev/warranty-postgres` exporta desde su raíz sólo:
`PostgresWarrantyPolicyStore`, `WarrantyPostgresError`, `loadWarrantyMigrations`,
`rollbackLastWarrantyMigration` y `runWarrantyMigrations`. `PgOutboxStore`, `PgSession`,
`PgUnitOfWork` y los repositorios/SQL internos no son superficie pública; se usan a través del
store.

## Límites y no-goals

- No hay servidor HTTP, autenticación, RBAC, broker, worker de entrega ni scheduler de vencimientos;
  el host/coordinador implementa enrutamiento, sincronización y compensaciones.
- Warranty no ejecuta reparaciones, movimientos de stock, dinero, impuestos, facturas, notas ni
  reembolsos, y no importa Billing, Inventory, WorkOrder, Documents, Identity, Party ni Catalog.
- No hay CRUD universal, setters ni acceso a tablas/rows crudas en la API pública; los DTOs de
  salida son proyecciones planas sin `companyId`.
- La paginación es keyset por cursor opaco; no se soporta `offset` en la fachada (los métodos
  internos históricos conservan su comportamiento, fuera de la superficie pública). Cada llamada de
  lectura ya abre su propia instantánea; para una foto consistente entre páginas bajo escrituras
  concurrentes el host debe envolver el recorrido en `store.withReadSnapshot`.
- El adaptador en memoria es un fake de tests/paridad, no persistencia de producción.
- No se emiten eventos de vencimiento derivado ni de `startClaimReview`/`startExecution`; el host
  consulta el estado o los hechos confirmados. Los límites de integración real (Billing no emite
  hoy invoice/activation, ausencia de broker) siguen documentados en
  [`host-adapter.md`](host-adapter.md) y [`readiness.md`](readiness.md).
