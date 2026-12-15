# @pazos-dev/identity-core

Núcleo del motor de identidad, tenencia y autorización: dominio, casos de uso y puertos, sin I/O, sin
framework y sin base de datos. El adaptador PostgreSQL es un paquete aparte y las implementaciones de
referencia de criptografía para Node viven en `@pazos-dev/identity-node`.

Resuelve tres cosas y sólo tres: autenticación (usuarios, credenciales, sesiones), tenencia (compañías,
membresías N:M, invitaciones) y autorización (roles, permisos registrados por el host,
`Authorization.can()` / `require()`). Los planes, la cobranza y los entitlements viven en el host, que
compone `puede = permiso AND entitlement` antes de llamar a cualquier motor de negocio.

## Composición

Los casos de uso son clases estáticas y reciben sus puertos por parámetro. El host puede llamarlos
directamente o construir una instancia reutilizable con `createIdentityEngine({ ports, config })`, que
devuelve un método enlazado por caso de uso público, sin contenedor de dependencias, service locator ni
estado de módulo:

```ts
import { createIdentityEngine, PermissionCatalog } from "@pazos-dev/identity-core";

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
    companyUnitOfWork,
    userUnitOfWork,
    permissionUnitOfWork,
    seats,
    seatUsage,
    membershipExistence,
    pendingInvitations,
    owners,
    maintenance,
    hasher,
    tokens,
    ids,
    clock,
    audit, // opcional
    idempotency, // opcional
    effectivePermissions, // opcional: lectura agregada S12/T15
  },
  config: {
    catalog: new PermissionCatalog([{ key: "inventory.stock.read" }]),
    lockoutPolicy: { maxFailedAttempts: 5, baseDelayMs: 60_000, maxDelayMs: 3_600_000 },
    sessionPolicy: { maxActiveSessionsPerUser: 3, onLimit: "revoke-oldest" },
  },
});

const listed = await engine.listSessions({ userId });
```

- Todo lo que entra al motor entra por parámetro: `Clock`, `SeatLimitReader`, `AuditWriter`,
  `PasswordHasher`, `TokenGenerator`, `IdGenerator`, unidades de trabajo, lectores especializados y el
  catálogo de permisos.
- Sin singletons ni estado de módulo: dos instancias de `createIdentityEngine` sobre puertos distintos no
  comparten nada. La instancia única, si hace falta, la arma el host.
- Los identificadores que devuelve son opacos para los otros motores.
- El paquete no tiene dependencias de runtime: ni base de datos, ni `node:crypto`, ni framework.

## Resultados públicos

Los resultados de los casos de uso exponen datos y vistas seguras para serializar:

- `SessionView` (`id`, `userId`, `companyId`, `status`, `issuedAt`, `expiresAt`, `absoluteExpiresAt`,
  `revokedAt?`, `deviceLabel?`) reemplaza a la entidad `Session` en los resultados; nunca lleva
  `tokenHash`.
- `InvitationView` (`id`, `companyId`, `email`, `roleIds`, `status`, `invitedByUserId?`, `expiresAt`,
  `acceptedAt?`, `revokedAt?`) reemplaza a la entidad `Invitation` en los resultados; nunca lleva
  `tokenHash`.
- Los tokens crudos sólo salen en los resultados que los crean: login, refresh, registro, invitación,
  reenvío de invitación, aceptación (token de verificación de correo) y pedido de recuperación.
- `ListSessions` es el único listado público y siempre usa paginación acotada (`DEFAULT_SESSION_PAGE_LIMIT`,
  `MAX_SESSION_PAGE_LIMIT`, orden determinista).

## Errores y garantías

Los errores son nombrados y se agrupan por concepto (`AuthenticationError`, `AuthorizationError`,
`CompanyContextError`, `ActorContextError`, `OwnershipError`, `IdempotencyError`, `MaintenanceError`,
`SessionListingError`, etc.). Las invariantes críticas viven en el dominio y en los casos de uso: cupo y
ownership bajo `CompanyUnitOfWork.runLocked`, anti-escalada con `ActorContext` fail-closed, protección
del último owner y de los roles de sistema, consumo único de desafíos y tokens, revocación en cascada y
auditoría sin secretos.

`RequestScope` permite memoizar por request la validación de contexto y los permisos efectivos una sola
vez, sin caché entre requests. `SyncPermissions` mantiene idempotente el catálogo del host en la tabla
`permission` para despliegues con versiones mezcladas.

## Documentación

- Diseño y decisiones: [`odd/tasks/identity-engine.md`](../../odd/tasks/identity-engine.md)
- Endurecimiento a producción T1–T16: [`odd/tasks/identity-production-audit.md`](../../odd/tasks/identity-production-audit.md)
- Límite con el plan: [`docs/adr/0001-tenencia-plan-y-cobranza.md`](../../docs/adr/0001-tenencia-plan-y-cobranza.md)

La lista exacta de símbolos exportados está fijada por `tests/public-api.test.mjs`: cualquier símbolo
nuevo o retirado debe actualizar esa lista junto con el cambio. El paquete está en versión `0.0.0` hasta
su primera publicación.

## Verificación

```bash
pnpm --filter @pazos-dev/identity-core run typecheck
pnpm --filter @pazos-dev/identity-core run test
```

Los tests corren con `node:test` sobre `dist/`, así que el paquete se construye antes de probarlo.
