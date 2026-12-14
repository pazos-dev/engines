# ADR 0001 — Tenencia, plan y cobranza: dónde termina el motor

- **Estado**: aceptado
- **Fecha**: 2026-12-13
- **Gobierna**: S3, S4, S10, S14 · D4, D5, D6, D18

## Contexto

El motor de identidad responde tres preguntas —quién sos, a qué compañía pertenecés, qué podés hacer
ahí— y ninguna más. La pregunta que **no** responde es la comercial: si la compañía pagó por lo que
querés hacer. Esa respuesta vive en el host, y este documento fija el límite para que nadie lo cruce
sin darse cuenta.

El límite no es una preferencia de diseño: es lo que permite usar el motor en un producto con planes y
en otro sin ellos, sin dos versiones del código.

## Decisión 1 — La tenencia es membresía, no pertenencia

Un usuario tiene una **membresía** por compañía (`Membership`), con sus roles y su estado. La compañía
nunca aparece adentro de `User`: el vínculo es la membresía, no un campo (D3).

Las consecuencias que el host tiene que conocer:

- Una persona en tres estudios contables es **una** identidad y tres membresías, con una sesión por
  compañía activa: la sesión fija la compañía (S2), así que cambiar de compañía es `ChangeActiveCompany`,
  no volver a entrar.
- Los motores de negocio siguen recibiendo `companyId` y `actorId` opacos y no saben que existe un
  usuario. Eso no cambia.
- El cupo es por compañía y cuenta **activos, suspendidos e invitaciones pendientes** (S15, S20): una
  suspensión no libera lugar, y una invitación reserva el suyo desde que se emite.

## Decisión 2 — Autorización y entitlement son dos chequeos, no uno

```
puede = permiso AND entitlement
```

- **Permiso** (`identity`): ¿esta membresía tiene la clave en su conjunto efectivo? Es lo que responde
  `can()` / `require()`, con la unión de los roles de la membresía intersectada con el catálogo
  habilitado y menos lo que la compañía desactivó (D27).
- **Entitlement** (host): ¿el plan de esta compañía incluye ese módulo? El motor no lo sabe y no tiene
  por qué saberlo.

Los dos chequeos se componen **en el borde**, del lado del backend, nunca en el navegador. Ocultar un
botón no es una medida de seguridad: es una cortesía. Una petición que llega sin pasar por los dos
chequeos tiene que ser rechazada por más que el botón existiera.

Ejemplo de composición en el host:

```ts
const context = await GetEffectivePermissions.execute(ports, { companyId, userId });
const entitled = plan.features.includes("inventory.stock.write");

if (!entitled || !Authorization.can(context, "inventory.stock.write")) {
  throw forbidden();
}
```

## Decisión 3 — El plan vive en el host; el motor sólo ve un número

La forma del plan en el host (D18):

```ts
Plan        = { planKey, maxUsers, features, limits }
CompanyPlan = { companyId, planKey, status, currentPeriodEnd, seats }
```

`status` es `trial | active | past_due | canceled` (D5). Al motor le cruza **una sola cosa**: `maxUsers`,
a través del puerto `SeatLimitReader`. No hay tabla de planes en este motor, ni una columna con un
`planKey`, y no la va a haber.

Que el motor no conozca el plan tiene un costo que conviene decir: el motor **no puede** decidir qué
hacer cuando un plan se reduce y la compañía queda por encima del cupo. Esa política es del host; lo
único que el motor garantiza es que **no se emiten reservas nuevas** por encima del límite y que **las ya
emitidas se aceptan** (D25), porque ya se pagaron al emitirse.

## Decisión 4 — El flag de edición es una feature, no un permiso

El plan también define si la compañía puede editarse (S14). Ese flag —`company.branding.edit`— es una
**feature del plan**, no una clave de permiso: la compañía que no pagó la edición no deja de tener
administradores, simplemente no puede cambiar su tema.

Reparto de responsabilidades para editar la compañía:

| Qué | Quién lo decide |
| --- | --- |
| Que la compañía pueda editarse | el host, por feature del plan (entitlement) |
| Que este usuario pueda editar | el motor, por `identity.company.settings.write` (permiso) |
| Qué es un nombre o un tema válidos | el motor, en el dominio (`Company`, `CompanySettings`) |

El `name` de la compañía es columna con su regla; el resto de la presentación vive en un jsonb
**validado** con `schemaVersion` y tope de tamaño (D14/D15). No hay un jsonb libre en este motor.

## Decisión 5 — Cobranza fuera del repositorio

No hay proveedor de pagos en el repositorio y no va a haberlo (D5). Cuando exista, el host proyecta los
webhooks del proveedor en `CompanyPlan`; el motor no se entera. Lo que sí está acá es la consecuencia de
un cambio de plan: el número de asientos, por `SeatLimitReader`.

## Decisión 6 — Lo que queda pendiente y no se hace en silencio

`company_id` en `inventory`, `contability` y `catalog` **no** entra en esta feature (D6). Identidad es
aditiva: agrega usuarios, compañías y membresías a un monorepo donde los otros tres motores todavía no
son multiempresa de punta a punta. Hacerlos multiempresa es una feature propia, con sus migraciones,
su relleno de datos y su doble lectura; colarla como «consecuencia» de la identidad sería el peor lugar
para enterarse de que faltó un `where`.

Lo que sí queda disponible desde hoy: los otros motores ya reciben `companyId` opaco, y `inventory` ya
tiene RLS sobre él. El día que se decida, la identidad no tiene que cambiar.

## Lo que este motor no hace, a propósito

- No guarda planes, precios, cupones ni facturas.
- No sabe qué módulos existen: las claves de permiso las registra el host (D28).
- No manda correos: devuelve el token y el host elige el transporte (D32).
- No decide si una compañía puede operar por falta de pago: eso es del host, y el motor sólo respeta el
  número de asientos que le pasan.
