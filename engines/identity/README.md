# identity

Motor de identidad, tenencia y autorización del monorepo `engines`. Reutilizable y embebible: no sabe qué
es una factura, un producto o un movimiento de inventario, y no depende de ningún otro motor.

## Qué resuelve

- **Autenticación**: usuarios, credenciales con scrypt, sesiones de token opaco con política de sesiones
  vivas concurrentes, verificación de correo, recuperación y cambio de contraseña, bloqueo por intentos.
- **Tenencia**: compañías, membresías N:M (un usuario pertenece a varias compañías, con una activa por
  sesión), invitaciones con cupo.
- **Autorización**: roles por compañía, permisos granulares registrados por el host, permisos
  desactivables por compañía, `Authorization.can()` / `require()`.
- **Gobierno y operación**: invariantes del owner, transferencia de propiedad, auditoría de seguridad,
  idempotencia, migraciones versionadas, mantenimiento por lotes y resolución de permisos por request.

Lo que **no** resuelve, a propósito: planes, precios, cobranza y entitlements. Eso vive en el host. En el
borde se compone:

```text
puede = permiso (identity) AND entitlement (host)
```

`identity` responde quién sos, a qué compañía pertenecés y qué podés hacer ahí; el host decide si el
módulo contratado habilita la operación.

## Estado

Implementado y verificado contra PostgreSQL real (T1–T25 de
[`odd/tasks/identity-production-audit.md`](odd/tasks/identity-production-audit.md)). La arquitectura y las
decisiones de diseño están en [`odd/tasks/identity-engine.md`](odd/tasks/identity-engine.md); los arreglos
previos de la pila, en [`odd/tasks/identity-stack-fixes.md`](odd/tasks/identity-stack-fixes.md); el límite
con el plan y la cobranza, en
[`docs/adr/0001-tenencia-plan-y-cobranza.md`](docs/adr/0001-tenencia-plan-y-cobranza.md). El contrato de
composición del host y la auditoría multiempresa de los otros motores están en
[`docs/integration-saas.md`](docs/integration-saas.md); la evaluación de funcionalidades futuras (MFA,
passkeys, OAuth/OIDC, SSO, ABAC, outbox, caché distribuida, particionado, sharding, servicio), en
[`docs/future-features.md`](docs/future-features.md).

## Paquetes

Un paquete publicable por artefacto:

| Paquete | Rol |
| --- | --- |
| [`@pazos-dev/identity-core`](packages/core/README.md) | Dominio, casos de uso, puertos y `createIdentityEngine`; sin I/O, sin base y sin framework. |
| [`@pazos-dev/identity-postgres`](packages/postgres/README.md) | Esquema canónico, migraciones versionadas, repositorios, unidades de trabajo, auditoría, idempotencia, mantenimiento y lectura agregada de permisos. |
| [`@pazos-dev/identity-node`](packages/node/README.md) | Implementaciones de referencia para Node de `PasswordHasher` (`ScryptPasswordHasher`) y `TokenGenerator` (`CryptoTokenGenerator`). |

`core` no importa a `postgres` ni a `node`. El host compone los tres; un host que sólo necesita reglas
instala sólo `core`.

## Composición en el host

El motor no tiene contenedor de dependencias ni estado de módulo. El host construye sus puertos una vez y
se los pasa a `createIdentityEngine({ ports, config })`, que devuelve una instancia reutilizable con un
método enlazado por caso de uso público:

```ts
import { randomUUID } from "node:crypto";
import {
  Authorization,
  createIdentityEngine,
  PermissionCatalog,
  RoleId,
} from "@pazos-dev/identity-core";
import {
  createSchema,
  migrateSchema,
  PgAuditWriter,
  PgCompanyPermissionRepository,
  PgCompanyRepository,
  PgCompanyUnitOfWork,
  PgCredentialRepository,
  PgDatabase,
  PgEffectivePermissionReader,
  PgIdempotencyStore,
  PgIdentityChallengeRepository,
  PgInvitationRepository,
  PgMaintenanceStore,
  PgMembershipExistenceReader,
  PgMembershipRepository,
  PgPendingInvitationReader,
  PgPermissionRepository,
  PgPermissionUnitOfWork,
  PgRoleRepository,
  PgSeatUsageQueries,
  PgSessionRepository,
  PgUserRepository,
  PgUserUnitOfWork,
} from "@pazos-dev/identity-postgres";
import {
  CryptoTokenGenerator,
  ScryptPasswordHasher,
} from "@pazos-dev/identity-node";
import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
await migrateSchema(pool); // versiones versionadas S14; nunca corre al importar

const database = new PgDatabase(pool);
const companies = new PgCompanyRepository(database);
const users = new PgUserRepository(database);
const credentials = new PgCredentialRepository(database);
const sessions = new PgSessionRepository(database);
const memberships = new PgMembershipRepository(database);
const roles = new PgRoleRepository(database);
const permissions = new PgPermissionRepository(database);
const companyPermissions = new PgCompanyPermissionRepository(database);
const invitations = new PgInvitationRepository(database);
const challenges = new PgIdentityChallengeRepository(database);
const effectivePermissions = new PgEffectivePermissionReader(database);

// El host registra las claves de identity y las de cada módulo que embebe (D28).
const catalog = new PermissionCatalog([
  { key: "inventory.stock.read" },
  { key: "inventory.stock.write" },
  { key: "contability.entry.write" },
  { key: "identity.company.settings.write", disableable: false },
]);

// Colaboradores del host (D18): el motor no conoce planes ni entitlements.
const plan = {
  async maxUsers(_companyId: string): Promise<number> { /* lee el plan contratado */ },
  async hasFeature(_companyId: string, _feature: string): Promise<boolean> { /* ... */ },
};

const engine = createIdentityEngine({
  ports: {
    companies,
    users,
    credentials,
    sessions,
    memberships,
    roles,
    permissions,
    companyPermissions,
    invitations,
    challenges,
    companyUnitOfWork: new PgCompanyUnitOfWork(database),
    userUnitOfWork: new PgUserUnitOfWork(database),
    permissionUnitOfWork: new PgPermissionUnitOfWork(database),
    seatUsage: new PgSeatUsageQueries(database),
    membershipExistence: new PgMembershipExistenceReader(database),
    pendingInvitations: new PgPendingInvitationReader(database),
    maintenance: new PgMaintenanceStore(database),
    effectivePermissions,
    // Puertos del host: el plan y el reloj son suyos (D18), igual que el reparto de ids.
    seats: {
      async maxUsers(companyId) {
        return plan.maxUsers(companyId.value);
      },
    },
    owners: {
      async ownerRoleId(companyId) {
        // El host conoce la convención de su plantilla: acá, el rol de sistema llamado Owner.
        const { rows } = await pool.query(
          `select id from role
            where company_id = $1 and is_system = true and name = 'Owner'`,
          [companyId.value],
        );
        if (rows.length !== 1) throw new Error(`owner role not found for ${companyId.value}`);
        return new RoleId(rows[0].id);
      },
    },
    clock: { now: () => new Date() },
    ids: { newId: () => randomUUID() },
    hasher: new ScryptPasswordHasher({ maxConcurrency: 4 }),
    tokens: new CryptoTokenGenerator(),
    audit: new PgAuditWriter(database),
    idempotency: new PgIdempotencyStore(database),
  },
  config: {
    catalog,
    // S4/A5: bloqueo progresivo configurable. Ausentes usan DEFAULT_LOCKOUT_POLICY.
    lockoutPolicy: { maxFailedAttempts: 5, baseDelayMs: 60_000, maxDelayMs: 3_600_000 },
    // S22/A16: hasta tres sesiones vivas por usuario (móvil, PC, etc.); al llegar al tope se revoca
    // la más antigua o se rechaza con SessionLimitReachedError según onLimit.
    sessionPolicy: { maxActiveSessionsPerUser: 3, onLimit: "revoke-oldest" },
  },
});

await engine.syncPermissions(); // idempotente: refleja el catálogo en la tabla permission

const registered = await engine.register({ email: "ana@example.com", password: "..." });
const login = await engine.login({
  email: "ana@example.com",
  password: "...",
  companyId: "00000000-0000-4000-8000-000000000001",
  deviceLabel: "web-chrome",
});
// login.token es el único instante en que el token crudo sale; login.session es una vista redactada.
const context = await engine.validateCompanyContext({
  token: login.token,
  companyId: login.session.companyId,
});
const allowed =
  Authorization.can(context.permissions, "inventory.stock.write") &&
  (await plan.hasFeature(context.company.id.value, "inventory"));
```

Para tests o una base nueva se puede usar `createSchema(pool)` (aplicación limpia de los archivos
base) seguida de `migrateSchema(pool)` (adopta el baseline y aplica los deltas); en producción se corre
sólo `migrateSchema(pool)`. Para un request que valida contexto y permisos, el host crea un
`RequestScope` por request con `engine.createRequestScope()` y lo descarta al terminar; no hay caché
entre requests ni estado de módulo.

## Límite entre autenticación, autorización y entitlement

- **Autenticación** (`Login`, `ValidateSession`, `ValidateCompanyContext`): responde si el token
  corresponde a una sesión viva, si el usuario está activo y si la compañía y la membresía activas
  permiten operar en esa compañía. `ValidateSession` es liveness de sesión + usuario;
  `ValidateCompanyContext` agrega compañía, membresía y permisos efectivos.
- **Autorización** (`Authorization`, `GetEffectivePermissions`, `AssignRole`, `UpdateRolePermissions`,
  etc.): permisos efectivos = unión de las claves de los roles de la membresía ∩ catálogo habilitado −
  permisos desactivados por la compañía. Las guardas anti-escalada y de ownership viven en el core y
  reciben el contexto del actor; no dependen de que el host recuerde aplicarlas.
- **Entitlement** (host): el plan contratado y sus features. El motor solo ve `maxUsers` por el puerto
  `SeatLimitReader`; nunca conoce planes, precios ni cobranza.

## Sesiones vivas concurrentes

La política es del host y se pasa en `config.sessionPolicy`:

```ts
sessionPolicy: { maxActiveSessionsPerUser: 3, onLimit: "revoke-oldest" }
```

- `maxActiveSessionsPerUser` es un entero ≥ 1 (default `1`).
- `onLimit: "revoke-oldest"` revoca las más antiguas para hacer lugar; `"reject"` corta el login con
  `SessionLimitReachedError` sin escribir.
- `Login` cierra vencidas, cuenta las vivas con `countLiveByUser` y aplica la política bajo el lock del
  usuario. `deviceLabel` es opcional (1..100 caracteres) y sirve para distinguir móvil/PC sin vincular
  hardware.
- El índice único parcial de una sola sesión fue reemplazado por un índice no único parcial mediante la
  migración v4; la serialización por usuario sigue garantizando que el tope no se supere.

### Cierre y rotación

`Logout` resuelve el token presentado una sola vez con `requireLiveSession` —así que un token
inexistente, revocado o vencido se rechaza con el mismo vocabulario que en cualquier otro request— y
adentro del lock del usuario revoca por el `id` de esa sesión, con el mismo instante con el que se
decidió que servía. Un `Refresh` concurrente rota el `token_hash` de la misma sesión (mismo `id` y
misma cadena) sin tomar ese lock: si el cierre volviera a resolver por el hash viejo, encontraría la
fila rotada como ausente y fallaría aunque la sesión siguiera viva. Cerrar dos veces no es éxito
silencioso: si la escritura no se aplica porque otro request ya revocó, cerró o venció la fila, el
caso de uso rechaza con `StaleSessionError`.

## DTOs redactados y tokens

Los resultados de los casos de uso exponen vistas seguras, nunca entidades con hashes:

- `SessionView`: `id`, `userId`, `companyId`, `status` (`active`/`revoked`), `issuedAt`, `expiresAt`,
  `absoluteExpiresAt`, `revokedAt?`, `deviceLabel?`; nunca `tokenHash`.
- `InvitationView`: `id`, `companyId`, `email`, `roleIds`, `status`, `invitedByUserId?`, `expiresAt`,
  `acceptedAt?`, `revokedAt?`; nunca `tokenHash`.
- Los tokens crudos sólo aparecen al crearlos: `LoginResult.token`, `RefreshResult.token`,
  `RegistrationResult.verificationToken`, `InviteMemberResult.token` / `ResendInvitationResult.token`,
  `AcceptInvitationResult.emailVerificationToken` y `PasswordResetRequestResult.token`.
- `ListSessions` es el único listado público y siempre devuelve una página acotada
  (`DEFAULT_SESSION_PAGE_LIMIT = 20`, `MAX_SESSION_PAGE_LIMIT = 100`, orden determinista por
  `issuedAt desc, id desc`). La revisión de paginación de T16 confirmó que no hay otro listado público
  expuesto: los demás resultados devuelven un agregado, conteos o lecturas internas acotadas por el
  caso de uso (`listActiveByUser` sin página sólo se usa adentro de `Login` y `RevokeAllSessions`, y
  `CompanyMemberships` carga la colección para invariantes de owner bajo el lock de la compañía).

## Cambios de API pública de T1–T25

Registrados acá y en `odd/tasks/identity-production-audit.md` (Log L7–L33):

- **Contexto de actor obligatorio (A2/T2)**: los casos de uso que conceden o modifican privilegios
  reciben `actor: { userId, companyId, membershipId }` y fallan cerrado (`ActorContextRequiredError`,
  `ActorMembershipInactiveError`, etc.). `CreateCompany` recibe `{ name, slug?, ownerUserId, roles:
  RoleSeed[] }` (sin `ownerRoleId`): crea compañía, roles iniciales y membresía owner en una sola
  transacción.
- **Opcionales de auditoría/correlación/idempotencia**: `audit?: AuditWriter`, `correlationId?` e
  `idempotencyKey?`; `InviteMemberResult.token` pasó a `string | null`, `RevokeSession` devuelve
  `RevokeSessionOutcome` (resultado o replay seguro). `Login` suma `lockoutPolicy` y `sessionPolicy`
  opcionales.
- **Firmas ampliadas**: `ChangePassword` suma `unitOfWork` + `users`; `VerifyEmail` suma `unitOfWork`;
  `ReactivateUser`, `CreateRole`, `DeleteRole`, `RevokeRole`, `EnablePermission` y `DisablePermission`
  requieren `clock`; `ResendInvitation`/`RevokeInvitation` requieren actor y puertos de resolución;
  `AcceptInvitation` suma `owners`, `companyPermissions` y `catalog`; `InvitationRepository` suma
  `findPendingByEmail`. `Register` devuelve `{ status: "alreadyRegistered" }` sin payload.
- **DTOs redactados (T16/A12)**: `SessionView` e `InvitationView` en todos los resultados; se retiró el
  acceso a `tokenHash` desde resultados públicos. `ChangeActiveCompany` conserva `deviceLabel`.
- **Exportaciones nuevas**: `createIdentityEngine`, `RequestScope`, casos de uso de mantenimiento
  (`PurgeEndedSessions`, `PurgeExpiredInvitations`, `PurgeConsumedChallenges`,
  `PurgeExpiredIdempotencyKeys`, `PruneSecurityAudit`, `PurgeDeletedAccountSecrets`),
  `RenameCompany`, `UpdateCompanySettings`, `UpdateUserSettings`, `SyncPermissions`,
  `ValidateCompanyContext`, `SuspendUser`, `ReactivateUser`, `DeleteUser`,
  `ReactivateCompany`, `ReactivateMember`, `AuditEntryError`, errores nombrados de
  contexto/owner/idempotencia/migración y constantes de política.
- **Endurecimiento T24**: `createIdentityEngine` suma `reactivateCompany` y `reactivateMember`; las
  mutaciones con compañía revalidan que la compañía siga activa bajo el lock y rechazan con
  `CompanyNotActiveError` (auditado); `ActorContext` exige que el usuario del actor esté activo
  (`ActorUserNotActiveError`, también al revalidar el emisor de una invitación); `ChangePassword` aplica
  la política de lockout del host (parámetro opcional al final); `LeaveCompany` recibe `sessions` y
  `companies` y revoca las sesiones del que se va; `Logout`, `RevokeSession` y `RevokeAllSessions`
  aceptan el `UserUnitOfWork` para hacer atómica la revocación con su auditoría (obligatorio desde
  T25); `AuditEntry` valida `correlationId` (1..200) al construirse; el tope de 4 KB de settings mide
  `jsonb::text`; y el predicado de sesión viva del adaptador incluye `issued_at <= now`. Los casos de
  uso con actor reciben ahora `companies` y/o `users` como puertos explícitos; los errores y
  resultados públicos conservan sus nombres.
- **Endurecimiento T25**: `Logout`, `RevokeSession` y `RevokeAllSessions` exigen `unitOfWork`
  obligatorio (se eliminó la rama autocommit) y `RequestPasswordReset` conserva una sola firma: se
  retiró el overload legacy de 6 argumentos; `ReactivateCompany` exige `actor` y autoriza con
  `identity.company.settings.write` o ownership activo; `SessionRepository` suma
  `listRevocableByUser` y separa el predicado revocable del de sesiones vivas —revocar, cerrar y rotar
  no exigen `issued_at <= now`, mientras las lecturas vivas, el conteo y el listado lo conservan—;
  `SuspendUser`/`DeleteUser` bloquean todas las compañías del usuario, `TransferOwnership`,
  `AssignRole` y `AddMember` validan que el usuario destino esté activo, las rutas de miembro rechazan
  actores con usuario inactivo, `CreateCompany`/`Login` traducen errores de lock a errores nombrados y
  la auditoría de rechazo de `AcceptInvitation` no referencia usuarios creados en la transacción
  revertida.
- **Puerto `UserUnitOfWork` (cierre T26)**: `runLockedWithCompanies` es obligatorio; `Login`,
  `SuspendUser` y `DeleteUser` no caen a `runLocked` cuando el adaptador no lockea las compañías.

## Compatibilidad de versiones

Los tres paquetes están en versión `0.0.0`, marcador de no publicado: el workflow de publicación se
niega a publicar esa versión (tag `identity-core-v*`). Cada paquete tiene un
`tests/public-api.test.mjs` que fija la **lista exacta** de símbolos exportados; cualquier exportación
nueva o retirada rompe ese pin y debe actualizarse junto con el cambio. `postgres` y `node` dependen de
`@pazos-dev/identity-core` por `workspace:*`; un cambio de contrato público del core se refleja en la
misma corrida de `pnpm check`.

## Verificación

Desde la raíz del monorepo:

```bash
pnpm check          # build + typecheck + test de todos los motores
pnpm lint           # oxlint
pnpm format:check   # gate de prettier
```

Los tests corren con `node:test` sobre `dist/`. Los de integración de PostgreSQL usan
`IDENTITY_TEST_DATABASE_URL` (default `postgres://postgres@127.0.0.1:5432/postgres`), una base
descartable por prueba; si la variable está definida y la base no responde, la suite falla en voz alta.
