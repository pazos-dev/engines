# @pazos-dev/identity-postgres

Adaptador PostgreSQL del motor de identidad, tenencia y autorización: es el dueño del esquema canónico y
de las garantías durables que el almacenamiento tiene que cumplir para que las reglas de
[`@pazos-dev/identity-core`](https://www.npmjs.com/package/@pazos-dev/identity-core) sobrevivan al primer
fallo. Es la implementación de referencia: cualquier otro adaptador durable se alinea a este DDL.

## Qué es y qué no es

Son tres cosas: el DDL de las trece tablas de
[`odd/tasks/identity-engine.md`](../../odd/tasks/identity-engine.md) (D11), las dos funciones que lo
aplican y lo revierten, y **un repositorio por agregado más la unidad de trabajo por compañía** que
serializa el cupo y el ownership con `SELECT id FROM company WHERE id = $1 FOR UPDATE` (D16, D24).

El motor no depende de este paquete. Una aplicación que sólo necesita las reglas de identidad instala
sólo el core; una que necesita durabilidad instala además un adaptador.

## Estado

T14 completa más `PgAuditWriter` de S6/A6, salvo el almacén de claves de idempotencia de D43 (necesita
una decimocuarta tabla). `SeatLimitReader` no está acá a propósito: el plan vive en el host (D18) y al
motor sólo cruza un número.

Huecos de puerto, anotados y **no** inventados acá:

- `company.settings` y `user.settings` no tienen escritura: ningún puerto del core las pide todavía.
- `invitation.accepted_at`/`revoked_at` e `invited_by_user_id` quedan nulas: el agregado no lleva el
  instante ni el actor, y el adaptador no lee un reloj para inventarlos.

## Los repositorios y la unidad de trabajo

Un archivo por agregado, un barril por carpeta y ninguno conoce el vocabulario de errores del core.

| Repositorio | Puerto | Tablas |
| --- | --- | --- |
| `PgUserRepository` | `UserRepository` | `"user"` |
| `PgCredentialRepository` | `CredentialRepository` | `credential` |
| `PgSessionRepository` | `SessionRepository` | `session` |
| `PgCompanyRepository` | `CompanyRepository` | `company` |
| `PgMembershipRepository` | `MembershipRepository` | `membership`, `membership_role` |
| `PgRoleRepository` | `RoleRepository` | `role`, `role_permission` |
| `PgInvitationRepository` | `InvitationRepository` | `invitation` |
| `PgPendingInvitationReader` | `PendingInvitationReader` | `invitation` (un `COUNT`) |
| `PgIdentityChallengeRepository` | `IdentityChallengeRepository` | `identity_challenge` |
| `PgCompanyPermissionRepository` | `CompanyPermissionRepository` | `company_disabled_permission` |
| `PgAuditWriter` | `AuditWriter` | `security_audit` |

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
- `runLocked` abre la transacción y toma `SELECT id FROM company WHERE id = $1 FOR UPDATE` **antes** del
  callback. Lo que el trabajo lea después ya nadie lo mueve: `maxUsers` y el conteo de membresías se leen
  adentro, después del bloqueo. Una compañía sin fila tira `CompanyNotLockableError` en vez de correr sin
  lock, porque un `FOR UPDATE` que no bloqueó nada es peor que un error.
- Las dos hacen `rollback` cuando el trabajo tira. Esa es la garantía que `Register`, `Login` y
  `AcceptInvitation` necesitan para no dejar media identidad escrita.
- `PgSessionRepository.insert` **no** captura el `23505` del único parcial de S7. La secuencia honesta es
  leer la viva, revocarla con `revoke` y cerrar la vencida con `closeExpiredByUser` antes de insertar; la
  revocación y el cierre son dos finales distintos y la fila los distingue.

### S7 resuelto en la base y en el barrido

Una sesión vencida y sin revocar sigue ocupando el lugar del único mientras nadie la cierre: el único
parcial no mira las fechas. `closeExpiredByUser` la cierra en una sola sentencia, anotando como
`closed_at` el primero de sus dos plazos y sin inventar una revocación. El login lo llama antes del alta,
así que el siguiente login libera el lugar y no choca contra `23505`.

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

**Índices que las consultas del core usan**, para que ninguna de ellas recorra una tabla:

| Índice | Archivo | Consulta |
| --- | --- | --- |
| `session (token_hash)` único | `130-session.sql` | `SessionRepository.findByTokenHash` |
| `invitation (token_hash)` único | `110-invitation.sql` | `InvitationRepository.findByTokenHash` |
| `identity_challenge (token_hash, purpose)` | `120-identity-challenge.sql` | `findByTokenHash(hash, purpose)` |
| `invitation (company_id) where pending` | `110-invitation.sql` | `countPendingByCompany` (L25) |
| `membership (company_id, status)` | `090-membership.sql` | el cupo efectivo, en un `COUNT` |
| `membership_role (company_id, role_id)` | `100-membership-role.sql` | `countMembers` de `DeleteRole` (L28) |

Y una ausencia deliberada: **ninguna clave foránea lleva `ON DELETE CASCADE`** (D41). Dar de baja a un
usuario es anonimizar su correo y conservar su historial; borrar a quien operó tiene que fallar, y falla
con `23503`.

## Archivos del esquema

Una creación por concepto y en orden de dependencia. Los números de archivo son **orden de aplicación
del SQL**: `010` va antes que `020` porque el segundo usa lo que crea el primero. Las versiones de
migración son otra cosa y viven en `src/migrations/`: `1` es el baseline anterior a
`135-session-ending.sql`, `2` es ese delta y `3` agrega `result` y `correlation_id` a `security_audit`.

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
| `130-session.sql` | `session`, el único de token y el único parcial de S7 (una sesión viva por usuario). |
| `135-session-ending.sql` | `closed_at`, la restricción de final y el único parcial que mira las dos columnas; es el delta de la versión 2. |
| `140-security-audit.sql` | `security_audit` (D37), con las dos claves foráneas que sostienen D41. |

## Creación y teardown

```ts
import { Pool } from "pg";
import {
  createSchema,
  dropSchema,
  migrateSchema,
} from "@pazos-dev/identity-postgres";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
await migrateSchema(pool); // aplica o adopta las versiones pendientes, en orden
await createSchema(pool); // creación limpia para tests/fresh: devuelve los quince archivos
await dropSchema(pool); // devuelve las trece tablas tiradas, en orden inverso
```

- `createSchema` aplica los archivos dentro de una transacción. Si algo falla, revierte todo: no queda
  medio esquema.
- Se niega a correr si alguna de las trece tablas ya existe (`SCHEMA_ALREADY_PRESENT`, nombrando la
  primera que encuentra). Crear un esquema sobre otro tiene que fallar en voz alta, porque un no-op en
  silencio no se puede distinguir de una base a medio crear. Después de `createSchema`, `migrateSchema`
  adopta las versiones 1 y 2 y aplica la versión 3 pendiente (columnas nuevas de auditoría).
- `dropSchema` tira las tablas en orden inverso al de creación, después la función, el dominio y el libro
  mayor de migraciones, también en una transacción. Es idempotente: sobre una base limpia no hace nada y
  no falla. Sin el orden inverso el primer `drop` chocaría con una clave foránea, así que el orden es la
  prueba de que las dependencias están bien declaradas.
- Con un `Pool` las tres toman una conexión y la devuelven, también cuando fallan. `begin` y `commit`
  enviados a un pool pueden caer en dos conexiones distintas.
- Un archivo cuyo nombre no respeta `NNN-topic.sql` se rechaza antes de tocar la base, y un
  **meta-comando de psql** (`\set`, `\ir`, …) también: el cliente de node-postgres no los entiende, así
  que un archivo que los use no crearía el esquema y el error aparecería lejos de su causa. Los dos
  rechazos son `SCHEMA_FILE_INVALID`.
- El paquete nunca migra ni crea el esquema al importarse. Si el anfitrión prefiere su propia
  herramienta, los archivos SQL son válidos para cualquier runner que respete el orden.

### Migraciones versionadas

`migrateSchema` implementa S14/A10 con tres versiones hacia adelante: la `1` es el baseline (todo lo
anterior a `135-session-ending.sql`), la `2` es ese delta y la `3` agrega `result` y `correlation_id` a
`security_audit` (S6/A6). `SCHEMA_MIGRATIONS` expone la lista ordenada con `version`, `name`, `sql` y
`checksum` sha-256; las dos primeras salen de `src/schema/` y la tercera vive en `src/migrations/`.

- Toma un **advisory lock** de sesión durante toda la corrida, así dos procesos que migran a la vez se
  serializan y cada versión se aplica una sola vez.
- Crea `schema_migration (version, name, checksum, applied_at)` si falta y aplica cada pendiente en su
  propia transacción junto con su fila del libro mayor: una migración a medias no deja registro.
- Una segunda corrida no aplica nada y devuelve `[]`.
- Si un checksum registrado no coincide con el del binario, rechaza con `SchemaMigrationError` y código
  `SCHEMA_MIGRATION_CHECKSUM_MISMATCH`: una migración ya aplicada no se reescribe en silencio.
- Una base creada por el `createSchema` anterior (las trece tablas, sin `schema_migration`) se **adopta**
  registrando las versiones cuyo estado ya tiene; si tenía el baseline sin `135`, se le aplican las
  versiones 2 y 3 conservando las filas; si ya tenía `135` pero no las columnas de auditoría, se le
  aplica solo la versión 3. Un esquema a medias, una versión desconocida o una forma de `session` o
  `security_audit` que no se reconoce fallan cerrado con `SchemaMigrationError` y código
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
- **`invitation.role_ids` es `uuid[]`**, no una tabla de paso: D11 fija trece tablas y la asignación que
  necesita garantía de inquilino es la que queda en `membership_role` al aceptar. La contra, dicha: esos
  ids no tienen clave foránea compuesta mientras la invitación está pendiente.
- **`session` tiene un único parcial `(user_id) where revoked_at is null and closed_at is null`** porque
  S7 no se puede sostener con dos logins simultáneos. `closeExpiredByUser` cierra por vencimiento sin
  revocar, y el barrido libera el lugar antes del alta.
- **`security_audit.id` es `bigint identity`**, no `uuid`: el core no le da identidad a `AuditEntry` y un
  registro de sólo agregado no necesita que el host invente un id.
- **El correo anonimizado de D41 tiene que tener forma válida** (`anon-<id>@deleted.invalid`): el `CHECK`
  del correo se aplica también a la baja, y así el único sigue siendo confiable.

## Requisitos

PostgreSQL 14 o superior, sin extensiones. El disparador está en `plpgsql`, que viene con el motor.

## Pruebas

Cuatro clases de prueba y ninguna se saltea en silencio:

- **Contrato estático** (`tests/schema-files.test.mjs`, `tests/public-api.test.mjs`): que los quince
  archivos se lean en orden, que cada tabla se cree después de las que referencia, que el teardown tire
  todo en orden inverso, que no haya meta-comandos y que las claves de D35 estén declaradas en el código
  —no en un comentario—.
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
  compañía esté bloqueada **antes** del callback (`FOR UPDATE NOWAIT` desde otra conexión, `55P03`), que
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
