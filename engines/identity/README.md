# identity

Motor de identidad, tenencia y autorización del monorepo `engines`. Reutilizable y embebible: no sabe qué
es una factura, un producto o un movimiento de inventario, y no depende de ningún otro motor.

## Qué resuelve

- **Autenticación**: usuarios, credenciales con scrypt, sesiones de token opaco, verificación de correo,
  recuperación y cambio de contraseña.
- **Tenencia**: compañías, membresías N:M (un usuario pertenece a varias compañías, con una activa por
  sesión), invitaciones con cupo.
- **Autorización**: roles por compañía, permisos granulares registrados por el host, permisos
  desactivables por compañía, `can()` / `require()`.
- **Gobierno**: invariantes del owner, transferencia de propiedad, auditoría de seguridad.

Lo que **no** resuelve, a propósito: planes, precios, cobranza y entitlements. Eso vive en el host, que
compone `puede = permiso AND entitlement` antes de llamar a cualquier motor de negocio.

## Estado

**Diseño cerrado, sin código.** El plan completo — 21 specs, 18 tareas y 43 decisiones con su razón —
está en [`odd/tasks/identity-engine.md`](odd/tasks/identity-engine.md). La primera tarea es T1.

## Paquetes previstos

```text
packages/
  core/       dominio + aplicación + contratos, sin I/O ni base de datos
  postgres/   adaptador: DDL versionado, repositorios, bloqueos por compañía
```

Un paquete publicable por artefacto, como el resto del monorepo. Nombres: `@pazos-dev/identity-core` y
`@pazos-dev/identity-postgres`.

## Cómo lo usa el host

```ts
const identity = createIdentityEngine({
  permissions: [...identityPermissions, ...inventoryPermissions, ...contabilityPermissions],
  seatLimit: planReader,     // el plan es del host; el motor solo ve un número
  audit: auditWriter,        // puerto propio; compartirlo con otros motores es otra decisión
  clock, ids, hasher, tokens,
});
```

El motor devuelve identificadores opacos. Los motores de negocio siguen recibiendo `companyId` y
`actorId` sin saber que existe un usuario.

## Verificación

Desde la raíz del monorepo: `pnpm check`, `pnpm lint` y `pnpm format:check`. Los tests de integración
usan PostgreSQL real (`IDENTITY_TEST_DATABASE_URL`) y cubren lo que no se descubre después: cupo bajo
concurrencia, dos owners eliminándose a la vez, membresía de una compañía con un rol de otra, y escalada
de privilegios.
