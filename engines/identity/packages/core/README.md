# @pazos-dev/identity-core

Núcleo del motor de identidad, tenencia y autorización: dominio y casos de uso, sin I/O, sin framework y
sin base de datos. El adaptador de PostgreSQL es un paquete aparte.

Resuelve tres cosas y solo tres: autenticación (usuarios, credenciales, sesiones), tenencia (compañías,
membresías N:M, invitaciones) y autorización (roles, permisos registrados por el host, `can()` /
`require()`). Los planes, la cobranza y los entitlements viven en el host, que compone
`puede = permiso AND entitlement` antes de llamar a cualquier motor de negocio.

- Todo lo que entra al motor entra por parámetro: `Clock`, `SeatLimitReader`, `AuditWriter`,
  `PasswordHasher`, `TokenGenerator`, `IdGenerator` y el catálogo de permisos.
- Sin singletons ni estado de módulo: la instancia única, si hace falta, la arma el host.
- Los identificadores que devuelve son opacos para los otros motores.

El plan completo — 21 specs, 18 tareas y 43 decisiones — está en
[`../../odd/tasks/identity-engine.md`](../../odd/tasks/identity-engine.md).

## Verificación

```bash
pnpm -r --filter "@pazos-dev/identity-*" run test
```

Los tests corren con `node:test` sobre `dist/`, así que el paquete se construye antes de probarlo.
