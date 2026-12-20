# @pazos-dev/identity-postgres

Adaptador PostgreSQL del motor de identidad, tenencia y autorización: es el dueño del esquema canónico y
de las garantías durables que el almacenamiento tiene que cumplir para que las reglas de
[`@pazos-dev/identity-core`](https://www.npmjs.com/package/@pazos-dev/identity-core) sobrevivan al primer
fallo. Es la implementación de referencia: cualquier otro adaptador durable se alinea a este DDL.

## Qué es y qué no es

Es el dueño del esquema canónico de [`odd/tasks/identity-engine.md`](../../odd/tasks/identity-engine.md)
(D11): los archivos base de las trece tablas originales, las migraciones versionadas hacia adelante
(`migrateSchema`, S14/A10), y **un repositorio por puerto más las unidades de trabajo por compañía,
usuario y catálogo** que serializan el cupo y el ownership con
`SELECT id FROM company WHERE id = $1 FOR NO KEY UPDATE` (D16, D24, T22). La fuerza `FOR NO KEY UPDATE`
sigue serializando escritores entre sí, pero es compatible con el `FOR KEY SHARE` de las claves foráneas
de `security_audit` y evita el deadlock 40P01 entre el lock de usuario y el de compañía. También implementa auditoría
(`PgAuditWriter`), idempotencia (`PgIdempotencyStore`), mantenimiento por lotes (`PgMaintenanceStore`)
y la proyección agregada de permisos (`PgEffectivePermissionReader`).

El motor no depende de este paquete. Una aplicación que sólo necesita las reglas de identidad instala
sólo el core; una que necesita durabilidad instala además un adaptador. `SeatLimitReader` y
`CompanyOwnerRoleReader` no están acá a propósito: el plan y el rol owner de la plantilla los resuelve
el host (D18, D23), y al motor sólo cruzan un número y un id.

## Estado

Implementado hasta T16 (S19/A12), sobre PostgreSQL real:

- **D34/A5** — `credential.failed_attempts` y `locked_until` se escriben con SQL atómico desde
  `PgCredentialRepository.recordFailedAttempt` / `resetLockout`; `Login` y `ChangePassword` aplican la
  política configurable por el host antes del KDF y la reinician en el éxito.
- **D43/A7** — la tabla `idempotency_key` existe por la migración v5, con alcance
  `(operation, company_id, actor_id, key_hash)`, `request_hash`, resultado seguro, vencimiento y
  `PgIdempotencyStore` (`insert ... on conflict do nothing` + `select ... for update`).
- **S8/A8** — `company.settings` y `user.settings` tienen lectura y escritura (`findSettings`,
  `updateSettings`, `updateName`) validadas por los value objects del core y persistidas como `jsonb` del
  dominio `identity_settings`; los casos de uso `RenameCompany`, `UpdateCompanySettings` y
  `UpdateUserSettings` ya las cablean.
- **S9/T11** — `invitation.accepted_at`, `revoked_at` e `invited_by_user_id` se leen y escriben; el
  índice único parcial `invitation_pending_email_uk` (migración v6) impide dos pendientes del mismo
  correo por compañía.
- **S22/A16** — `session.device_label` existe (migración v4) y el índice único parcial de una sola sesión
  fue reemplazado por el índice no único parcial `session_live_idx`; la política de sesiones vivas
  concurrentes la aplica el core bajo el lock del usuario.
- **S12/T15** — `PgEffectivePermissionReader` resuelve membresía, claves crudas y claves efectivas en una
  sola consulta; `RequestScope` del core memoiza por request sin caché entre requests.
- **S15/A14** — `PgMaintenanceStore` ejecuta los barridos por lotes con `ctid` y límite parametrizado;
  la migración v8 agrega los índices de mantenimiento.
- **Migraciones** — `migrateSchema` aplica ocho versiones hacia adelante con libro mayor, checksums y
  advisory lock; nunca migra al importar el paquete.
- **T24** — las mutaciones de compañía revalidan que la compañía esté activa bajo el lock; `LeaveCompany`
  revoca las sesiones del que se va; `Logout`, `RevokeSession` y `RevokeAllSessions` comparten transacción
  con su auditoría aceptada; `AuditEntry` valida `correlationId` (1..200) antes del INSERT; el tope de 4 KB
  de settings mide `jsonb::text`; el predicado de sesión viva incluye `issued_at <= now`; y
  `ReactivateCompany`/`ReactivateMember` persisten la reactivación con auditoría aceptada/rechazada.

## Los repositorios y la unidad de trabajo

Un archivo por agregado, un barril por carpeta y ninguno conoce el vocabulario de errores del core.

| Repositorio | Puerto | Tablas |
| --- | --- | --- |
| `PgUserRepository` | `UserRepository` | `"user"` (incluye settings jsonb) |
| `PgCredentialRepository` | `CredentialRepository` | `credential` (hash, algoritmo y bloqueo D34) |
| `PgSessionRepository` | `SessionRepository` | `session` (vivas, revocadas, cerradas, `device_label`) |
| `PgCompanyRepository` | `CompanyRepository` | `company` (nombre, slug, estado y settings jsonb) |
| `PgMembershipRepository` | `MembershipRepository` y `MembershipReader` | `membership`, `membership_role` |
| `PgMembershipExistenceReader` | `MembershipExistenceReader` | `membership` (existencia por compañía/usuario) |
| `PgSeatUsageQueries` | `SeatUsageQueries` | `membership` (un `COUNT` de activas + suspendidas) |
| `PgRoleRepository` | `RoleRepository` | `role`, `role_permission` |
| `PgPermissionRepository` | `PermissionRepository` | `permission` (espejo del catálogo) |
| `PgPermissionUnitOfWork` | `PermissionUnitOfWork` | transacción de `SyncPermissions` |
| `PgInvitationRepository` | `InvitationRepository` | `invitation` |
| `PgPendingInvitationReader` | `PendingInvitationReader` | `invitation` (un `COUNT` de pendientes vigentes) |
| `PgIdentityChallengeRepository` | `IdentityChallengeRepository` | `identity_challenge` |
| `PgCompanyPermissionRepository` | `CompanyPermissionRepository` | `company_disabled_permission` |
| `PgEffectivePermissionReader` | `EffectivePermissionReader` | membresía + roles + permisos efectivos en una consulta |
| `PgAuditWriter` | `AuditWriter` | `security_audit` |
| `PgIdempotencyStore` | `IdempotencyStore` | `idempotency_key` |
| `PgMaintenanceStore` | `MaintenanceStore` | barridos por lotes sobre seis tablas |

`PgDatabase` es el canal: los puertos no reciben un handle de transacción, así que el cliente de la
transacción en curso viaja por `AsyncLocalStorage`. El contexto es **del pool**, no del objeto, así que
dos `PgDatabase` sobre el mismo pool son el mismo canal y ninguna composición del host puede dejar una
escritura en autocommit sin darse cuenta.

```ts
import { Pool } from "pg";
import {
  PgCompanyRepository,
  PgCompanyUnitOfWork,
  PgDatabase,
  PgUserRepository,
  PgUserUnitOfWork,
  Register,
} from "@pazos-dev/identity-postgres";
import { ... } from "@pazos-dev/identity-core";

const database = new PgDatabase(pool);
const users = new PgUserRepository(database);
const unitOfWork = new PgCompanyUnitOfWork(database);
const userUnitOfWork = new PgUserUnitOfWork(database);

// Register escribe usuario, credencial y desafío: la unidad de trabajo los hace todo o nada.
await userUnitOfWork.run(() =>
  Register.execute(userUnitOfWork, users, credentials, challenges, hasher, ids, tokens, clock, input),
);

// Toda mutación que cambie el cupo o el ownership va por acá, y la compañía se bloquea antes del trabajo.
await unitOfWork.runLocked(companyId, async () => { ... });
```

- `run` es atomicidad y nada más: es lo que necesita el alta de una compañía (D22), donde la fila todavía
  no existe.
- `runLocked` abre la transacción y toma `SELECT id FROM company WHERE id = $1 FOR NO KEY UPDATE`
  **antes** del callback. Lo que el trabajo lea después ya nadie lo mueve: `maxUsers` y el conteo de
  membresías se leen adentro, después del bloqueo. Una compañía sin fila tira `CompanyNotLockableError`
  en vez de correr sin lock, porque un `FOR NO KEY UPDATE` que no bloqueó nada es peor que un error.
  `FOR NO KEY UPDATE` (y no `FOR UPDATE`) es la fuerza elegida en T22: dos escritores de la misma compañía
  se siguen serializando, pero el `FOR KEY SHARE` que PostgreSQL toma en las FK de auditoría ya no cierra
  el ciclo usuario -> compañía -> usuario (40P01).
- Las dos hacen `rollback` cuando el trabajo tira. Esa es la garantía que `Register`, `Login` y
  `AcceptInvitation` necesitan para no dejar media identidad escrita.
- `PgSessionRepository.insert` ya no depende de un índice único parcial: la migración v4 lo reemplazó
  por `session_live_idx` no único porque la política del host admite N sesiones vivas (S22/A16). El tope
  lo aplica `Login` bajo el lock del usuario (`countLiveByUser` + política `revoke-oldest`/`reject`).
- `PgSessionRepository.closeExpiredByUser` cierra las vencidas sin revocar con una sola sentencia,
  anotando como `closed_at` el primero de sus dos plazos; cerrar y revocar siguen siendo finales distintos
  y la fila los distingue.

### Sesiones vivas y cierre (S7, S22/A16)

Una sesión vencida y sin revocar sigue siendo una fila no terminada hasta que el barrido la cierre;
`closeExpiredByUser` anota `closed_at` con el primer plazo real y nunca inventa una revocación. El login
lo llama antes del alta. Con la política configurable, el adaptador expone `countLiveByUser` como lectura
estrecha y respalda la convivencia con el índice parcial no único `session_live_idx`
(`revoked_at is null and closed_at is null`); el core serializa por usuario y aplica el tope. Todas las
lecturas de sesión viva (conteo, listado, validación) usan el mismo predicado que `Session.isActiveAt`,
incluido `issued_at <= now`, así que una fila emitida en el futuro no cuenta ni se lista; las revocaciones
usan el predicado revocable `REVOCABLE_SESSION` (sin `issued_at <= now`, con token esperado y liveness), así
que una fila emitida en el futuro sí se puede revocar (T25). `Logout` revoca por el `id` que resolvió el
token en su preview y con ese mismo instante: un `Refresh` concurrente que ya rotó el `token_hash` deja la
fila viva y revocable por id, no la convierte en una sesión desconocida.

`PgAuditWriter` escribe `security_audit` con la entrada cerrada del core: `action`, `resource`, actor
y compañía opcionales (claves foráneas), `changes` como arreglo jsonb, `result` (`accepted`/`rejected`),
`correlation_id` e instantes. Comparte la transacción de `PgDatabase` cuando el caso de uso lo llama
adentro de la unidad de trabajo, y corre en autocommit cuando registra un rechazo fuera de la
transacción fallida; nunca recibe contraseñas, tokens ni hashes.

## Lo que la base garantiza y el código no puede garantizar solo

D35 es la razón de existir de este paquete: el aislamiento entre compañías no puede depender de que cada
consulta se acuerde de filtrar por `company_id`. Vive en dos formas.

**Claves foráneas compuestas** — el límite de inquilino cruza la fila, así que la base lo comprueba:

| Tabla | Clave | Destino | Qué impide |
| --- | --- | --- | --- |
| `role` | `company_id` | `company (id)` | un rol huérfano de compañía |
| `membership` | `company_id` | `company (id)` | una membresía huérfana de compañía |
| `membership_role` | `(company_id, membership_id)` | `membership (company_id, id)` | una membresía de otra compañía |
| `membership_role` | `(company_id, role_id)` | `role (company_id, id)` | **un rol de la compañía B en una membresía de A** |
| `role_permission` | `(company_id, role_id)` | `role (company_id, id)` | un permiso escrito bajo otra compañía |
| `session` | `(company_id, user_id)` | `membership (company_id, user_id)` | una sesión en una compañía de la que el usuario no es miembro (S14) |
| `invitation`, `security_audit` | `company_id` | `company (id)` | filas fuera de toda compañía |

Los destinos `membership (company_id, id)` y `role (company_id, id)` existen por esto: sin ese par único
la base no puede comparar la compañía de los dos extremos. Una clave foránea de una sola columna, por
`id`, aceptaría el cruce.

**Únicos** — la carrera la resuelve la base, no una pre-consulta del caso de uso:

| Único | Archivo | Qué cierra |
| --- | --- | --- |
| `user (email_normalized)` | `030-user.sql` | dos usuarios con el mismo correo |
| `company (slug)` | `020-company.sql` | dos altas simultáneas con el mismo slug (L24) |
| `membership (company_id, user_id)` | `090-membership.sql` | dos membresías del mismo usuario |
| `role (company_id, name_normalized)` | `060-role.sql` | dos roles de la misma compañía |
| `membership_role (membership_id, role_id)` | `100-membership-role.sql` | el mismo rol dos veces |
| `role_permission (role_id, permission_key)` | `070-role-permission.sql` | el mismo permiso dos veces |
| `company_disabled_permission (company_id, permission_key)` | `080-company-disabled-permission.sql` | desactivar dos veces |
| `invitation_pending_email_uk` | migración v6 | dos invitaciones pendientes del mismo correo en una compañía |
| `idempotency_key_scope_uk` | migración v5 | dos claves de idempotencia en el mismo alcance |

**Índices que las consultas del core usan**, para que ninguna de ellas recorra una tabla:

| Índice | Archivo | Consulta |
| --- | --- | --- |
| `session (token_hash)` único | `130-session.sql` | `SessionRepository.findByTokenHash` |
| `invitation (token_hash)` único | `110-invitation.sql` | `InvitationRepository.findByTokenHash` |
| `identity_challenge (token_hash, purpose)` | `120-identity-challenge.sql` | `findByTokenHash(hash, purpose)` |
| `invitation (company_id) where pending` | `110-invitation.sql` | `countPendingByCompany` (L25) |
| `invitation_pending_email_uk` | migración v6 | duplicado pendiente por correo |
| `membership (company_id, status)` | `090-membership.sql` | el cupo efectivo, en un `COUNT` |
| `membership_role (company_id, role_id)` | `100-membership-role.sql` | `countMembers` de `DeleteRole` (L28) |
| `session_live_idx (user_id) where live` | migración v4 | sesiones vivas del usuario y política concurrente |
| `session_company_live_idx (company_id, user_id)` | migración v7 | `revokeByCompany` y `revokeByCompanyAndUser` |
| `role_permission_permission_idx (permission_key, company_id, role_id)` | migración v7 | reasignación y retiro del catálogo |
| `session_maintenance_idx`, `invitation_maintenance_idx`, `identity_challenge_maintenance_idx`, `security_audit_occurred_at_idx`, `user_deleted_idx` | migración v8 | barridos por lotes de mantenimiento |
| `idempotency_key_expires_idx` | migración v5 | limpieza de claves vencidas |

Y una ausencia deliberada: **ninguna clave foránea lleva `ON DELETE CASCADE`** (D41). Dar de baja a un
usuario es anonimizar su correo y conservar su historial; borrar a quien operó tiene que fallar, y falla
con `23503`.

## Archivos del esquema

Una creación por concepto y en orden de dependencia. Los números de archivo son **orden de aplicación
del SQL**: `010` va antes que `020` porque el segundo usa lo que crea el primero. Las versiones de
migración son otra cosa y viven en `src/migrations/`: `1` es el baseline anterior a
`135-session-ending.sql`, `2` es ese delta y `3` a `8` son los deltas posteriores (auditoría, sesiones
concurrentes, idempotencia, invitación pendiente única, índices de consulta e índices de
mantenimiento).

| Archivo | Qué crea |
| --- | --- |
| `010-support.sql` | El dominio `identity_settings` (D14, D42) y la función `identity_touch_updated_at()`. |
| `020-company.sql` | `company`, su único de slug y su trigger. |
| `030-user.sql` | `"user"` (palabra reservada, siempre entre comillas), `email_normalized` generada y su único. |
| `040-credential.sql` | `credential`, una por usuario, con `algorithm` (D38) y el bloqueo por intentos (D34). |
| `050-permission.sql` | `permission`, el espejo del catálogo del host con `active`/`retired` (D21, D28). |
| `060-role.sql` | `role`, con `name_normalized` y el par `(company_id, id)` como destino de claves compuestas. |
| `070-role-permission.sql` | `role_permission` y su clave foránea compuesta. |
| `080-company-disabled-permission.sql` | `company_disabled_permission`. |
| `090-membership.sql` | `membership`, sus dos únicos y los índices del cupo. |
| `100-membership-role.sql` | `membership_role`: **las dos claves compuestas de D35**. |
| `110-invitation.sql` | `invitation`, su único de token y el índice parcial de pendientes. |
| `120-identity-challenge.sql` | `identity_challenge`, con el par `(token_hash, purpose)` como clave. |
| `130-session.sql` | `session`, el único de token y el índice parcial inicial de S7 (la migración v4 lo reemplaza por `session_live_idx` no único). |
| `135-session-ending.sql` | `closed_at`, la restricción de final y el índice parcial que mira las dos columnas; es el delta de la versión 2. |
| `140-security-audit.sql` | `security_audit` (D37), con las dos claves foráneas que sostienen D41; la versión 3 agrega `result` y `correlation_id`. |

La migración v5 crea además `idempotency_key`, y `migrateSchema` crea el libro mayor `schema_migration`:
una base migrada queda con quince tablas (las trece base + `idempotency_key` + `schema_migration`).

## Creación y teardown

```ts
import { Pool } from "pg";
import {
  createSchema,
  dropSchema,
  migrateSchema,
} from "@pazos-dev/identity-postgres";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
// En producción o sobre una base existente: sólo migra (adopta el baseline si hace falta).
await migrateSchema(pool);
// Para una base nueva de tests/fresh: primero los archivos base y después los deltas.
// await createSchema(pool);
// await migrateSchema(pool);
await dropSchema(pool); // devuelve las tablas tiradas, en orden inverso
```

- `createSchema` aplica los archivos dentro de una transacción. Si algo falla, revierte todo: no queda
  medio esquema.
- Se niega a correr si alguna de las trece tablas base ya existe (`SCHEMA_ALREADY_PRESENT`, nombrando
  la primera que encuentra). Crear un esquema sobre otro tiene que fallar en voz alta, porque un no-op en
  silencio no se puede distinguir de una base a medio crear. Después de `createSchema`, `migrateSchema`
  adopta las versiones 1 y 2 y aplica las versiones 3 a 8 pendientes (auditoría, sesiones concurrentes,
  idempotencia, invitación, índices y mantenimiento).
- `dropSchema` tira las tablas base en orden inverso al de creación, después la función, el dominio,
  `idempotency_key` y el libro mayor de migraciones, también en una transacción. Es idempotente: sobre
  una base limpia no hace nada y no falla. Sin el orden inverso el primer `drop` chocaría con una clave
  foránea, así que el orden es la prueba de que las dependencias están bien declaradas.
- Con un `Pool` las tres toman una conexión y la devuelven, también cuando fallan. `begin` y `commit`
  enviados a un pool pueden caer en dos conexiones distintas.
- Un archivo cuyo nombre no respeta `NNN-topic.sql` se rechaza antes de tocar la base, y un
  **meta-comando de psql** (`\set`, `\ir`, …) también: el cliente de node-postgres no los entiende, así
  que un archivo que los use no crearía el esquema y el error aparecería lejos de su causa. Los dos
  rechazos son `SCHEMA_FILE_INVALID`.
- El paquete nunca migra ni crea el esquema al importarse. Si el anfitrión prefiere su propia
  herramienta, los archivos SQL son válidos para cualquier runner que respete el orden.

### Migraciones versionadas

`migrateSchema` implementa S14/A10 con ocho versiones hacia adelante: `1` baseline, `2`
`session-ending`, `3` `audit-context` (`result` y `correlation_id`), `4` `concurrent-sessions`
(`device_label`, índice vivo no único), `5` `idempotency-key`, `6` `invitation-pending-email`,
`7` `query-indexes` y `8` `maintenance-indexes`. `SCHEMA_MIGRATIONS` expone la lista ordenada con
`version`, `name`, `sql` y `checksum` sha-256; las dos primeras salen de `src/schema/` y las demás
deltas viven en `src/migrations/`.

- Toma un **advisory lock** de sesión durante toda la corrida, así dos procesos que migran a la vez se
  serializan y cada versión se aplica una sola vez.
- Crea `schema_migration (version, name, checksum, applied_at)` si falta y aplica cada pendiente en su
  propia transacción junto con su fila del libro mayor: una migración a medias no deja registro.
- Una segunda corrida no aplica nada y devuelve `[]`.
- Si un checksum registrado no coincide con el del binario, rechaza con `SchemaMigrationError` y código
  `SCHEMA_MIGRATION_CHECKSUM_MISMATCH`: una migración ya aplicada no se reescribe en silencio.
- Una base creada por un `createSchema` legado (las trece tablas base, sin `schema_migration`) se
  **adopta** registrando las versiones cuyo estado ya tiene y aplicando los deltas que faltan: si tenía
  el baseline sin `135`, se le aplican 2..8 conservando las filas; si ya tenía `135` pero no las columnas
  de auditoría, se le aplican 3..8; si ya tenía las columnas de auditoría, se le aplican 4..8. Un esquema
  a medias, una versión desconocida o una forma de `session`, `security_audit`, idempotencia o índices
  que no se reconoce fallan cerrado con `SchemaMigrationError` y código
  `SCHEMA_MIGRATION_STATE_UNKNOWN`.
- No hay migraciones destructivas automáticas al importar ni al inicializar el paquete: el host decide
  cuándo llamar a `migrateSchema`.

## Decisiones que un revisor va a querer discutir

- **`CLAVES FORÁNEAS ENTRE AGREGADOS, AL REVÉS QUE EL MOTOR CONTABLE.** El adaptador de `contability` no
  las usa porque su core comprueba existencia al leer. Acá D35 las exige: son la garantía que el código
  no puede dar. La diferencia es deliberada.
- **`nombre_normalizado` y `email_normalized` son columnas generadas** (`lower(btrim(...))`), no texto que
  el adaptador tenga que acordarse de escribir normalizado. Un `Ana@Example.com` no entra: el único sólo
  sirve si la forma guardada es una sola.
- **Estados como `text` + `CHECK` y no como `enum`.** Agregar un estado a un enum necesita
  `ALTER TYPE ... ADD VALUE`, que no puede correr dentro de una transacción y que en ninguna versión debe
  usarse en la misma transacción que lo agrega. Las uniones cerradas del core ya están cerradas en el
  dominio; acá se rechaza lo que no pertenece a la unión.
- **Configuraciones como dominio `jsonb` validado** (D14), no como blob: objeto, `schemaVersion` entero
  positivo y 4 KB de tope. Las claves conocidas las valida el value object del core; la base se niega a
  guardar lo que no se podría migrar después (D42).
- **`invitation.role_ids` es `uuid[]`**, no una tabla de paso: D11 fija trece tablas base (la única
  adicional es `idempotency_key` por migración) y la asignación que necesita garantía de inquilino es la
  que queda en `membership_role` al aceptar. La contra, dicha: esos ids no tienen clave foránea compuesta
  mientras la invitación está pendiente.
- **`session` tiene un índice parcial no único `(user_id) where revoked_at is null and closed_at is
  null`**: la migración v4 reemplazó el único de S7 porque S22/A16 permite configurar N sesiones vivas
  por usuario. El tope lo garantiza el lock del usuario en `Login`, no un índice que impediría la
  política de dos o tres sesiones; `closeExpiredByUser` sigue cerrando por vencimiento sin revocar.
- **`security_audit.id` es `bigint identity`**, no `uuid`: el core no le da identidad a `AuditEntry` y un
  registro de sólo agregado no necesita que el host invente un id.
- **El correo anonimizado de D41 tiene que tener forma válida** (`deleted-<marker>@users.invalid`): el
  `CHECK` del correo se aplica también a la baja, y así el único sigue siendo confiable.

## Requisitos

PostgreSQL 14 o superior, sin extensiones. El disparador está en `plpgsql`, que viene con el motor.

## Pruebas

Cinco clases de prueba y ninguna se saltea en silencio:

- **Contrato estático** (`tests/schema-files.test.mjs`, `tests/public-api.test.mjs`): que los quince
  archivos base se lean en orden, que cada tabla se cree después de las que referencia, que el teardown
  tire todo en orden inverso, que no haya meta-comandos y que las claves de D35 estén declaradas en el
  código —no en un comentario—; la lista exacta de exportaciones está fijada por `public-api.test.mjs`.
- **Migraciones** (`tests/migrations.test.mjs`): libro mayor y checksums, re-ejecución sin cambios,
  concurrencia con advisory lock, upgrade con filas sembradas, adopción de una base legada, deriva de
  checksum y rechazo de estados parciales o desconocidos.
- **Integración contra PostgreSQL real** (`tests/schema.test.mjs`, `tests/tenancy.test.mjs`): una base
  descartable por prueba. Se crea el esquema, se intenta **violar** D35 y se afirma que la base rechaza
  con el código correcto: una membresía de la compañía A con un rol de la compañía B, dos membresías del
  mismo usuario en la misma compañía, dos usuarios con el mismo correo, dos roles con el mismo nombre,
  sesiones vivas duplicadas y el borrado de un usuario que operó.
- **Repositorios** (`tests/identity-repositories.test.mjs`, `tests/tenancy-repositories.test.mjs`): cada
  puerto por su interfaz contra la base real, con los choques de los únicos y las claves compuestas.
- **Bloqueo y atomicidad** (`tests/unit-of-work.test.mjs`, `tests/atomicity.test.mjs`): que la fila de la
  compañía esté bloqueada **antes** del callback (la sonda usa `FOR UPDATE NOWAIT` desde otra conexión
  para comprobar que el lock `FOR NO KEY UPDATE` está tomado, `55P03`), que
  el segundo `runLocked` espere al primero y que `run` no serialice; y que un fallo en el medio de
  `Register`, `Login` y `AcceptInvitation` no deje nada escrito, con el control sin transacción al lado
  mostrando lo que sí deja.

```bash
pnpm --filter @pazos-dev/identity-postgres run test
```

La conexión se toma de `IDENTITY_TEST_DATABASE_URL` y, si falta, de
`postgres://postgres@127.0.0.1:5432/postgres`. Si la variable **no** está definida y el servidor local no
responde, las pruebas de integración se saltean con el motivo en el log. Si la variable **sí** está
definida y la base no responde, la suite falla: no se saltea una integración pedida explícitamente.
`pretest` reconstruye `dist` antes de correr, así que las pruebas nunca miran un build viejo.
