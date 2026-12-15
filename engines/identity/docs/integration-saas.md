# Integración SaaS: contrato del host y auditoría multiempresa

Deliverable de T18 (S16 de [`odd/tasks/identity-production-audit.md`](../odd/tasks/identity-production-audit.md)).
Describe cómo un host SaaS compone `identity` con los motores de negocio, qué responsabilidades quedan de
su lado, y qué tienen y qué les falta hoy a `inventory`, `contability` y `catalog` para aislar inquilinos.
La auditoría de los otros motores es de sólo lectura: sus faltantes se documentan como features
independientes y no se modificaron en esta feature (A15).

## Regla de composición

El principio que ordena todo el borde es una conjunción de dos chequeos distintos (D4 de
[`identity-engine.md`](../odd/tasks/identity-engine.md), Decisión 2 del
[ADR 0001](adr/0001-tenencia-plan-y-cobranza.md)):

```text
Acceso permitido = autorización válida AND entitlement válido
```

- **Autorización** la responde `identity`: ¿esta membresía, en esta compañía, tiene el permiso en su
  conjunto efectivo?
- **Entitlement** lo responde el host: ¿el plan contratado de esta compañía incluye el módulo o la
  capacidad?

Los dos chequeos se hacen en el backend, en el borde, nunca en el navegador. Ocultar un botón es cortesía,
no seguridad. Y los motores no se importan entre sí: se comunican por identificadores opacos
(`companyId`, `actorId`/`userId`) que el host traduce; ningún motor de negocio conoce la existencia de
`identity` ni viceversa.

## Contrato del host: el recorrido de una petición

El host resuelve, en este orden, identidad, compañía activa, membresía, autorización, plan,
entitlements, límites de uso y contexto de ejecución de cada motor (S16):

1. **Identidad y sesión.** El request trae un token bearer opaco. `identity` guarda sólo el hash; la
   sesión viva se valida contra la base (`ValidateSession` es liveness de sesión + usuario activo).
2. **Contexto de compañía.** En cada request que opera sobre una compañía se llama
   `ValidateCompanyContext` (o el `RequestScope` equivalente). Devuelve
   `{ session, company, membership, permissions }` y falla cerrado si:
   - la sesión no está viva o el usuario no está activo;
   - el `companyId` pedido no es el de la compañía activa de la sesión (`CompanyContextError`);
   - la compañía está suspendida o archivada;
   - la membresía está inactiva.

   Que el `companyId` del request tenga que coincidir con la sesión es lo que impide que una pestaña
   vieja o un request cruzado use los permisos de una compañía en otro inquilino. Cambiar de compañía es
   `ChangeActiveCompany`, que revalida compañía y membresía dentro del lock destino.
3. **Autorización.** `companyContext()` ya resolvió los permisos efectivos una sola vez por request
   (T15/S12). Con eso el host consulta `Authorization.can(context.permissions, clave)` o
   `Authorization.require(...)`. Los permisos efectivos son la unión de las claves de los roles de la
   membresía ∩ catálogo habilitado − lo desactivado por la compañía; nunca se derivan de datos del
   cliente. Las guardas anti-escalada y de ownership viven en el core y no dependen de que el host las
   recuerde.
4. **Plan y entitlement.** El host consulta su propio modelo de plan y decide si la compañía contrató el
   módulo. El motor nunca ve planes, precios ni cobranza (D18, D5): sólo recibe `maxUsers` por el puerto
   `SeatLimitReader`.
5. **Límites de uso.** El único límite de uso que implementa `identity` es el cupo de asientos
   (`maxUsers`), contando membresías activas, suspendidas e invitaciones pendientes (D25, D26, S10/A9).
   Cualquier otro límite del plan (cuotas, cantidad de libros, almacenamiento, rate limit) es del host.
6. **Contexto de ejecución del motor.** Con la compañía y el actor ya validados, el host entrega a cada
   motor su propio `company_id` (y `actorId` cuando el motor lo admite) como identificador opaco. Cada
   motor decide cómo lo aplica: `inventory` lo fija como alcance de la instancia y en la sesión de
   Postgres (`app.company_id`); `catalog` elige los esquemas del inquilino; `contability` relaciona la
   compañía con su libro contable.

Composición típica del borde:

```ts
const scope = engine.createRequestScope(); // uno por request, se descarta al terminar

const context = await scope.companyContext({ token, companyId });

const entitled = await plans.hasFeature(context.company.id.value, "inventory");
const permitted = Authorization.can(context.permissions, "inventory.stock.write");

if (!entitled || !permitted) {
  throw forbidden(); // el motor nunca vio el plan
}

const result = await inventory.forCompany(context.company.id.value).stocks.list(...);
```

`RequestScope` memoiza por request (contexto por token+compañía y permisos por compañía+usuario) y muere
con el request. No hay caché entre requests ni estado de módulo: una revocación de sesión, un cambio de
membresía o un cambio de permisos se ve en el siguiente request en cualquier instancia, sin bus de
invalidación y sin Redis (T15/S12).

## Frontera de garantías: core y host

| Garantía | Quién la da |
| --- | --- |
| Autenticación, sesión viva, usuario activo, compañía activa, membresía activa | `identity` (core + transacción) |
| Permisos efectivos dentro de la compañía, anti-escalada, roles de sistema y owner | `identity` |
| Cupo de asientos sin sobreasignación (bajo lock de compañía) | `identity` |
| Invariantes del owner, transferencia, suspensión y baja | `identity` |
| Auditoría de seguridad de actos de identidad | `identity` (con `AuditWriter` cableado) |
| Idempotencia de operaciones sensibles de identidad | `identity` (D43/T9) |
| Revocación de sesiones por suspensión/baja/ cambio de contraseña | `identity` |
| Plan, entitlements, features y estado de suscripción | host |
| Cobranza, pagos y webhooks del proveedor | host (fuera de este repo) |
| Rate limiting por IP, cuenta y endpoint | host |
| Coordinación de `maxUsers` cuando cambia el plan | host, bajo el lock de compañía |
| Aplicación de permisos y entitlements antes de llamar a cada motor | host |
| Fijación del `company_id` de ejecución de cada motor | host |
| Envío de correos (verificación, invitación, reset) | host (D32) |
| Traducción de errores nombrados a HTTP | host |

## Responsabilidades del host que no viven en `identity`

### Entitlements

El plan define features (`Plan { planKey, maxUsers, features, limits }`, D18). Un feature puede habilitar
una capacidad que no es un permiso: por ejemplo `company.branding.edit` decide si la compañía puede
editarse, mientras que `identity.company.settings.write` decide si este usuario puede editar (ADR 0001,
Decisión 4). Nunca se reemplaza un permiso por un feature ni al revés.

### Pagos, facturación y suscripciones

Quedan fuera de `identity` por decisión (D5, ADR 0001 Decisión 5): no hay tabla de planes, columna
`planKey`, precios ni proveedor de pagos en el motor. Cuando exista, el host proyecta los webhooks del
proveedor en su `CompanyPlan` y traduce el estado (`trial | active | past_due | canceled`) en la política
que corresponda. El motor sólo recibe el número de asientos. Si un plan se reduce y la compañía queda por
encima del cupo, qué hacer es política del host; `identity` garantiza que no se emitan reservas nuevas por
encima del límite y que las invitaciones ya emitidas se acepten (D25).

### Rate limiting

`identity` implementa el bloqueo por credencial (D34/A5): contador de intentos fallidos y `locked_until`
con retroceso progresivo, chequeo antes del KDF y bajo lock de usuario, respuesta externa opaca. El límite
por IP, por cuenta y por endpoint es del host (A5). El host debe evitar que la política de bloqueo permita
bloquear cuentas legítimas de forma indefinida con intentos maliciosos, y no debe convertir el error de
credenciales en un oráculo de existencia de usuarios.

### Coordinación de `maxUsers` bajo el lock de compañía

El host lee y escribe el plan por su cuenta, pero `identity` lee `maxUsers` dentro de
`CompanyUnitOfWork.runLocked` al crear compañía, agregar miembro o invitar (D16, D24, S10/A9). Si el host
cambia `maxUsers` por fuera de ese lock, queda una ventana en la que una operación que consume cupo lee un
límite viejo y sobreasigna asientos. El contrato (`ports.ts`, `CompanyUnitOfWork`) exige que el cambio de
plan lea y escriba el límite bajo el mismo bloqueo de la fila de `company` (un `runLocked(companyId, ...)`
o un `SELECT ... FOR NO KEY UPDATE` equivalente en su transacción). El lock de compañía es
`FOR NO KEY UPDATE` desde T22 para no cerrar el ciclo con las claves foráneas de auditoría.

### Políticas de sesión y de bloqueo

Las dos políticas son del host y se pasan en `createIdentityEngine({ ports, config })`:

- `sessionPolicy: { maxActiveSessionsPerUser, onLimit }` (S22/A16, default `1` y `"revoke-oldest"`).
  `onLimit: "reject"` corta el login con `SessionLimitReachedError` sin escribir. `deviceLabel` es una
  etiqueta opcional (1..100) para distinguir móvil/PC; **no** vincula hardware ni es una sesión
  criptográficamente atada al dispositivo.
- `lockoutPolicy: { maxFailedAttempts, baseDelayMs, maxDelayMs }` (A5, default 5 / 60 s / 1 h).

El host decide los valores por producto/plan y los cambia por despliegue; no hay estado mutable de
política dentro del motor.

### Claves de idempotencia

El host pasa `idempotencyKey` en las operaciones que la aceptan (`InviteMember`, `AcceptInvitation`,
`TransferOwnership`, `RevokeSession`, `CreateCompany`). El motor guarda la clave con alcance
`(operation, companyId, actorId, key_hash)`, detecta reuso con datos distintos (`IdempotencyError`), es
atómico con la operación, expira por TTL y nunca devuelve secretos en un replay (`InviteMemberResult.token`
pasa a `string | null`). `Register` quedó fuera por decisión documentada (L16). El host debe recordar que
idempotencia no es control de concurrencia: son garantías distintas (S7).

### Mantenimiento programado

`identity` expone barridos por lotes y configurables (A14/T14): `PurgeEndedSessions`,
`PurgeExpiredInvitations`, `PurgeConsumedChallenges`, `PurgeExpiredIdempotencyKeys`, `PruneSecurityAudit`
y `PurgeDeletedAccountSecrets`. El host decide la retención, el tamaño de lote y cuándo correrlos (cron o
scheduler fuera del motor). No hay scheduler ni proceso de fondo dentro del core.

### Wiring de `CompanyOwnerRoleReader`

El motor no reconoce roles por nombre. Al crear una compañía la plantilla del host define los roles
iniciales y exactamente un `isOwner`; después, los casos de uso que no traen una compañía en la entrada
(`SuspendUser`, `ReactivateUser`, `DeleteUser`, y la revalidación de `AcceptInvitation`) resuelven el rol
owner de cada compañía por el puerto `CompanyOwnerRoleReader.ownerRoleId(companyId)`. El host debe
implementarlo contra su convención (por ejemplo, el rol de sistema llamado `Owner`) y **fallar ruidoso**
si no encuentra exactamente uno: si devuelve un id equivocado, los invariantes del último owner se aplican
al rol incorrecto.

### Catálogo de permisos y sincronización

El host registra las claves de `identity` y las de cada módulo que embebe (`PermissionCatalog`, D28) y
llama a `syncPermissions()` en el despliegue; es idempotente para despliegues con versiones mezcladas
(T15). Las claves no pueden depender de datos del cliente sin validar.

### Auditoría

`AuditWriter` es opcional en los puertos pero el host debe cablearlo en producción (`PgAuditWriter`). El
host aporta `correlationId` por request. `identity` distingue auditoría de actos aceptados (dentro de la
transacción de negocio) de rechazos durables (login fallido, denegación de autorización), y nunca guarda
contraseñas ni tokens crudos (A6/T7). Retención y borrado de auditoría vieja son del host vía
`PruneSecurityAudit`.

### Cambios de API pública de T1–T15 que el host debe absorber

Resumen; el detalle está en [`README.md`](../README.md) y en el `## Log` de la feature audit:

- Contexto de actor obligatorio y fail-closed en los casos de uso que conceden o modifican privilegios
  (A2/T2); `CreateCompany` ahora recibe `{ name, slug?, ownerUserId, roles: RoleSeed[] }` y crea compañía,
  roles iniciales y membresía owner en una única transacción (T1).
- `ValidateCompanyContext` nuevo; `ValidateSession` queda como sesión + usuario (A4/T3).
- Opcionales `audit`, `correlationId` e `idempotencyKey`; `InviteMemberResult.token` es
  `string | null`; `RevokeSession` devuelve `RevokeSessionOutcome`; `Login` suma políticas opcionales.
- Firmas ampliadas con `unitOfWork`, `clock`, actor y puertos de resolución en `ChangePassword`,
  `VerifyEmail`, `ReactivateUser`, `CreateRole`, `DeleteRole`, `RevokeRole`, `EnablePermission`,
  `DisablePermission`, `ResendInvitation`, `RevokeInvitation`, `AcceptInvitation`; `Register` devuelve
  `{ status: "alreadyRegistered" }` sin payload.
- DTOs redactados (`SessionView`, `InvitationView`, nunca hashes), `ChangeActiveCompany` preserva
  `deviceLabel`, entrada nueva `RenameCompany`, `UpdateCompanySettings`, `UpdateUserSettings`,
  `RequestScope`, `createIdentityEngine`, `SyncPermissions` y los casos de uso de mantenimiento.
- Migraciones versionadas: el host corre `migrateSchema(pool)`; `createSchema` es para tests o base nueva.
  Los paquetes están en `0.0.0` y la lista exacta de exports está fijada por los `public-api.test.mjs`.

## Auditoría multiempresa de `inventory`, `contability` y `catalog`

Inspección de sólo lectura del árbol actual (`feat/identity-production-hardening`). Ninguno de estos
motores fue modificado.

### `inventory`

**Lo que tiene.**

- `company_id` en las siete tablas de inquilino y como parte de la identidad: PK compuestas
  `(company_id, id)` en `warehouse`, `location`, `movement` y `reservation`
  (`engines/inventory/packages/postgres/schema/01-warehouse.sql:9,12`,
  `02-location.sql:2,7`, `03-movement.sql:2,23`, `06-reservation.sql:2,12`), únicos compuestos con la
  empresa adelante (`location.sql:9`, `04-stock.sql:15` con `nulls not distinct`,
  `05-stock-minimum.sql:6`) y claves foráneas compuestas que impiden referenciar otra empresa
  (`03-movement.sql:25-33`, `04-stock.sql:16-17`).
- RLS real en las siete tablas: función `current_company()` que lee
  `current_setting('app.company_id', true)`, `enable` + `force row level security` y políticas con
  `using` y `with check`
  (`engines/inventory/packages/postgres/schema/08-row-level-security.sql:21-62`). Sin la variable, la
  política falla cerrado. La migración `001-rls-force.up.sql` fija el mismo estado. El `force` obliga a
  que siembra y mantenimiento usen un rol con `bypassrls` y a que la aplicación conecte con un rol que no
  sea dueño ni alcance todas las filas (`packages/postgres/README.md`).
- Contexto de tenant: la empresa es alcance de la instancia (`CompanyId` en
  `packages/core/src/domain/shared/value-objects/company-id.ts`), no un campo de cada DTO (decisión
  multiempresa S1/S5). `PgSession` fija `set local app.company_id = <empresa>` dentro de la transacción
  (`packages/postgres/src/pg/session.ts:292`), de modo que el valor no queda pegado a la conexión del
  pool; además verifica que el rol de aplicación no alcance todas las filas
  (`packages/postgres/src/pg/session.ts:30-36`). `InventoryDb` se arma con la empresa
  (`packages/postgres/src/inventory-db.ts:169-175`) y rechaza un `ArticleCatalog` de otra empresa con
  `CatalogScopeMismatchError` (`inventory-db.ts:228-239`; el puerto declara `readonly company`
  en `packages/core/src/application/movement/ports.ts:28-30`).

**Lo que le falta o queda como feature independiente.**

- **Frontera de identidad entre motores.** `company_id` es `text` sin clave foránea a `company(id)` de
  `identity` (que es `uuid`); es deliberado —el inventario no importa ni conoce `identity`— pero el host
  debe garantizar que el mismo inquilino use el mismo identificador en ambos. No hay integración de ciclo
  de vida: suspender o archivar una compañía en `identity` revoca sesiones, pero no bloquea por sí solo
  una operación de inventario si el host no la corta antes. Tampoco hay `actor_id` salvo en `movement`
  (`migrations/002-actor.up.sql`, nullable): no hay auditoría de actor en el resto de las tablas.
- **Integración de sesión/transacción con otros motores.** `PgSession` de inventario fija el alcance de
  empresa; `catalog` usa una sesión con esquemas calificados y `set local search_path`. Compartir una
  transacción entre ambos motores en la misma base exige que el host componga la sesión y el alcance, y
  eso todavía no está documentado como contrato conjunto ni probado entre motores.
- **Rol de aplicación en despliegue.** La garantía de RLS depende de que el host provisione un rol de
  aplicación no dueño y sin `bypassrls`; el repositorio no lo provisiona (está documentado como requisito
  de despliegue).

### `contability`

**Lo que tiene.**

- El aislamiento contable es el **libro** (`ledger`), no la compañía: `ledger`
  (`packages/adapter-postgres/schema/040-ledger.sql`) y todo lo demás cuelga de `ledger_id`
  (`account` por `chart_of_accounts_id` y `ledger_id` en diarios, períodos, asientos, líneas, contador de
  numeración e idempotencia: `schema/060-journal.sql` a `110-idempotency-record.sql`).
- El contrato del host está explícito en `docs/INTEGRATION.md`: la transacción real, la lectura de lo
  propio escrito, la concurrencia y las restricciones durables son obligaciones del anfitrión
  (`HA01`–`HA06`, `HA16`, `HA20`, `HA22`, `HA43`), no del core.
- `docs/specs/ledger.md:41-42` declara fuera de alcance «Empresa, sociedad, tenant, usuario y
  autorización»: el libro es la entidad de aislamiento y el `ledgerId` lo elige el llamador.

**Lo que le falta o queda como feature independiente.**

- **No existe `company_id` ni contexto de tenant.** Ninguna tabla tiene columna de compañía, no hay RLS
  (`schema/` no declara políticas) y el adaptador PostgreSQL todavía no implementa los puertos durables:
  el paquete es sólo creación de esquema (`packages/adapter-postgres/README.md:18-25`). El host debe
  mapear compañía → libro(s) y garantizar que un request no elija un `ledgerId` de otra compañía; hoy
  nada en la base impide ese cruce si el mapeo del host falla.
- **Lecturas globales que cruzan libros.** `PostedMovementsQuery.hasPostedLines(accountId)` responde
  sobre **todos** los libros a propósito (`docs/INTEGRATION.md`, `HA21`). Expuesta a un request de
  inquilino, sería una lectura entre tenants; el host debe mantenerla fuera del plano de inquilino o
  acotarla en una feature futura.
- **Sin migraciones versionadas.** El esquema se crea una sola vez con `createSchema`; no hay libro de
  versiones ni estrategia de evolución para datos existentes (`packages/adapter-postgres/README.md`).

### `catalog`

**Lo que tiene.**

- Aislamiento por **esquema por catálogo**: cuatro esquemas `<catalogName>_<domain>` (`articles`,
  `categories`, `attributes`, `compatibilities`) y sentencias que califican el esquema del catálogo en
  cada consulta (`engines/catalog/src/postgres/articles/queries.ts:109-121,139`), de modo que el catálogo
  es un dato de la operación y no un estado de la conexión (`src/postgres/postgres.ts:20-28`; decisión
  S14 de `odd/tasks/sesion-y-unidad-de-trabajo.md`).
- Una sesión de Postgres puede servir a varios catálogos: el `search_path` se fija por transacción con
  `set local` (`src/postgres/session.ts:262`) y el README documenta «one per tenant» como la forma
  multiempresa (`README.md:190-222`).
- El host puede abrir una sesión, repartirla y cerrarla una vez (`PostgresSession.open` /
  `Catalog.withSession`), compartiendo transacción con otros motores.

**Lo que le falta o queda como feature independiente.**

- **No hay `company_id` ni RLS.** El aislamiento depende por completo de que el host elija el
  `catalogName` correcto para cada inquilino; no hay columna de compañía ni política en la base que lo
  respalde. Un adaptador armado con el catálogo de otro inquilino lee y escribe ese catálogo sin error.
- **El nombre del catálogo no está atado a la identidad.** No hay convención ni validación que derive
  `catalogName` del `companyId` de `identity`, ni vínculo referencial con `article_id` (inventario lo
  trata como id opaco).
- **`createSchema` no es una migración.** Borra y recrea los cuatro esquemas; el README advierte que
  sobre datos reales los borra (`README.md:230`). No hay historial de versiones para inquilinos con datos.
- **Contexto de tenant por operación.** Hoy el inquilino viaja en el adaptador (nombre de esquema), no en
  una sesión de base como `app.company_id`; combinar ambos modelos con el resto de los motores es una
  decisión de integración pendiente.

### Resumen de la auditoría

| Motor | `company_id` | Restricciones compuestas | RLS / RECENA | Contexto de tenant | Estado |
| --- | --- | --- | --- | --- | --- |
| `inventory` | Sí, en 7 tablas | PK/FK/únicos compuestos con `company_id` | Sí: `force` + `using`/`with check` por `current_company()` | `CompanyId` de instancia + `set local app.company_id` | Fuerte; faltan rol de aplicación y lazo con identidad |
| `contability` | No | No (alcance por `ledger_id`) | No | Ausente; obligaciones del host (`HA*`) | Sin aislamiento multiempresa durable todavía |
| `catalog` | No (esquema por catálogo) | Únicos por esquema de catálogo | No | `catalogName` por adaptador; esquemas calificados | Aislamiento por convención del host, sin respaldo en la base |

### Features independientes propuestas (no implementadas acá)

Ninguna de estas se ejecuta dentro de la feature de `identity`; cada una requiere su propio ODD, sus
decisiones, migraciones y pruebas (A15, D6).

1. **`contability` multiempresa.** Decidir si `company_id` entra en `ledger` (y se propaga a las tablas
   hijas) o si el mapeo compañía→libro queda en el host con una tabla de pertenencia; agregar RLS y
   contexto de tenant en el adaptador durable; acotar o retirar del plano de inquilino las lecturas
   globales como `hasPostedLines`; implementar los puertos durables con las obligaciones `HA*` y su
   corredor de migraciones.
2. **`catalog` multiempresa.** Llevar el inquilino a una garantía de base: `company_id` + RLS en las
   tablas del catálogo, o una política explícita que respalde el esquema por inquilino; derivar y validar
   el catálogo desde el `companyId` de `identity`; agregar migraciones versionadas antes de usarlo con
   datos reales; definir el contrato de `article_id` opaco con `inventory`.
3. **Ciclo de vida de compañía entre motores.** Definir cómo una compañía suspendida/archivada en
   `identity` deja de operar en los motores de negocio (el host corta en el borde o una feature de
   coordinación lo hace en cada base), y cómo se comparte el `companyId` opaco entre motores sin
   importarlos entre sí.
4. **Sesión y transacción compartidas entre motores.** Documentar y probar el contrato de una sesión de
   Postgres del host que combine el alcance por `app.company_id` de `inventory`, los esquemas
   calificados de `catalog` y el futuro alcance de `contability`, con una sola transacción y un solo
   commit/rollback.
5. **Identidad de actor y auditoría cruzada.** Extender `actor_id` opaco y la correlación de auditoría a
   los motores que hoy no lo registran (por ejemplo `contability` y el resto de `inventory`), sin acoplar
   los motores entre sí: es el host quien traduce `actorId`/`correlationId`.

Nada de lo anterior requiere Kafka, RabbitMQ, Redis, microservicios ni infraestructura distribuida. La
composición es en proceso, sobre PostgreSQL compartido, con el host como único punto que conoce identidad,
plan y motores a la vez.
