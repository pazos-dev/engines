# WorkOrder — readiness (T9.14)

Rama `feat/workorder-engine`, código en `81059af9`. Spec: S17–S33 y R1–R8 de
[`odd/tasks/workorder.md`](../odd/tasks/workorder.md). **No se publicó ni se mergeó nada.**

## Verificación observada

Node v26.13.0, PostgreSQL 18.6 (cluster descartable), comandos desde la raíz:

| Comando                                                               | Resultado        |
| --------------------------------------------------------------------- | ---------------- |
| `pnpm --filter @pazos-dev/workorder-core run build` / `typecheck`     | exit 0           |
| `pnpm --filter @pazos-dev/workorder-core run test`                    | exit 0 · 261/261 |
| `pnpm --filter @pazos-dev/workorder-postgres run build` / `typecheck` | exit 0           |
| `pnpm --filter @pazos-dev/workorder-postgres run test`                | exit 0 · 69/69   |
| `pnpm lint`                                                           | exit 0           |
| `pnpm format:check`                                                   | exit 0           |

Los [permisos mínimos](../README.md#roles-y-permisos) se probaron en una copia temporal de la suite de
PostgreSQL: 69/69 con esos grants más `select` sobre `outbox_delivery`, que solo necesitan dos pruebas
que lo consultan como rol de aplicación (sin él fallan esas dos). La suite del repositorio otorga
permisos más amplios que los mínimos.

`pnpm check` raíz y el CI remoto **no se corrieron** en esta verificación.

Con los cambios posteriores de borrado de clave y corte de cronómetros: `build`, `typecheck` y
`test` de los dos paquetes (core 268/268, PostgreSQL 71/71), `pnpm lint` y `pnpm format:check` con
exit 0. Los permisos mínimos no se volvieron a probar.

Con S34 (una salida entra como cosa una sola vez, migración `0008`): `build`, `typecheck` y `test`
de los dos paquetes (core 278/278, PostgreSQL 82/82). Evidencia: `c/chaining.test.mjs:40,56,68,78,90`,
`p/concurrency.test.mjs:26`, `p/parity.test.mjs:241`, `p/migrations.test.mjs:406`.

Con S35 (reingreso, migración `0009`): `build`, `typecheck` y `test` de los dos paquetes (core
290/290, PostgreSQL 85/85), `pnpm lint` y `pnpm format:check` con exit 0. Evidencia:
`c/reentry.test.mjs`, `p/reentry.test.mjs`, `p/migrations.test.mjs`.

Con S36 (trazabilidad, migración `0010`): `build`, `typecheck` y `test` de los dos paquetes (core
301/301, PostgreSQL 90/90), `pnpm lint` y `pnpm format:check` con exit 0. Evidencia:
`c/traceability.test.mjs`, `p/concurrency.test.mjs`, `p/lifecycle.test.mjs`,
`p/migrations.test.mjs`. La devolución en Inventory y Valuation es un mapeo del host sin prueba de
punta a punta, con los [límites documentados](host-adapter.md#stock-inventory-y-costo-valuation).

Con las correcciones de la revisión externa (unidad física en una entrega, destinos de lo entregado,
compensaciones en líneas reabiertas; sin migración): `build`, `typecheck` y `test` de los dos paquetes
(core 304/304, PostgreSQL 91/91), `pnpm lint` y `pnpm format:check` con exit 0. Evidencia:
`c/review-findings.test.mjs`, `p/review-findings.test.mjs`.

Con «una unidad, un lugar» (S35, migración `0011`): `build`, `typecheck` y `test` de los dos paquetes
(core 310/310, PostgreSQL 93/93), `pnpm lint` y `pnpm format:check` con exit 0. Evidencia:
`c/units.test.mjs`, `p/review-findings.test.mjs`, `p/migrations.test.mjs`.

## Cobertura S17–S33

Rutas relativas a `packages/`; el número es la línea de la prueba. `c/` = `core/tests/application/`,
`d/` = `core/tests/domain/`, `p/` = `postgres/tests/`.

| Spec | Tema                                                               | Evidencia                                                                                                                                                                   |
| ---- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S17  | Trabajos, técnicos, materiales, diagnósticos, equipos, seguimiento | Conjunto de S18–S33; `c/commands.test.mjs:38`, `c/notes.test.mjs:45`, `c/time.test.mjs:209`, `p/lifecycle.test.mjs:62`, `p/aggregate.test.mjs:16`                           |
| S18  | Orden de cliente o interna                                         | `d/order.test.mjs:15,27`; `c/chaining.test.mjs:25`; `c/outputs.test.mjs:106`                                                                                                |
| S19  | Entradas, salidas, ingreso                                         | `d/order.test.mjs:43,96,110`; `c/things.test.mjs:10,36`; `c/outputs.test.mjs:6`                                                                                             |
| S20  | Destino previsto y real                                            | `c/outputs.test.mjs:54,75,127,141`; `c/closing.test.mjs:32,54,298`; `c/things.test.mjs:51`                                                                                  |
| S21  | Líneas y estados                                                   | `d/line.test.mjs:65,85,121,130,148,166,183`; `c/input-capture.test.mjs:106`                                                                                                 |
| S22  | Autorización sin importes                                          | `c/authorizations.test.mjs:43,205,306,318`; `d/authorization.test.mjs:21,44,53`                                                                                             |
| S23  | Historial y versiones                                              | `c/notes.test.mjs:110,265`; `c/commands.test.mjs:279`; `p/rls.test.mjs:120`                                                                                                 |
| S24  | Materiales y encadenado                                            | `c/materials.test.mjs:46,87,148,181`; `c/chaining.test.mjs:106,124`; `c/closing.test.mjs:42,277`                                                                              |
| S25  | Plantillas                                                         | `c/templates.test.mjs:86,139,169,205,332`; `p/templates.test.mjs:66,148,226`                                                                                                |
| S26  | Tiempo                                                             | `c/time.test.mjs:72,119,131,156,209`; `c/time-finished-lines.test.mjs:116,125,142,167`; `p/time.test.mjs:54,222,253`; `p/time-finished-lines.test.mjs:24,49`                                                |
| S27  | Agenda                                                             | `c/appointments.test.mjs:83,135,186,278`; `p/appointments.test.mjs:157,181`                                                                                                 |
| S28  | Preventivo                                                         | `c/preventive.test.mjs:116,249,260,356,371`; `p/preventive.test.mjs:63,154,203`                                                                                             |
| S29  | Numeración desde 1000                                              | `d/order.test.mjs:6`; `c/commands.test.mjs:38,53`; `c/number-immutability.test.mjs:7`; `p/concurrency.test.mjs:70`                                                          |
| S30  | Fronteras y reloj                                                  | `c/closing.test.mjs:174,220`; `c/time.test.mjs:72`; `c/preventive.test.mjs:116`. Que no haya imports entre motores se ve en los `package.json`; no hay prueba que lo vigile |
| S31  | Orden cerrada, retrabajo, reapertura                               | `c/rework.test.mjs:12,46`; `c/closing.test.mjs:121,228,253`; `d/reopening.test.mjs:5`                                                                                       |
| S32  | Clave del equipo                                                   | `c/secrets.test.mjs:105,138,163,254,264,281`; `p/device-access.test.mjs:111,162,196`                                                                                        |
| S33  | Plazo de entrega                                                   | `d/order.test.mjs:131,145,178`; `c/closed-deadline.test.mjs:23,41,50`; `c/queries.test.mjs:88`                                                                              |

Transversales: idempotencia y concurrencia (`c/mutations.test.mjs:31`, `p/concurrency.test.mjs:86,105,128`),
RLS (`p/rls.test.mjs:28,56`), migraciones (`p/migrations.test.mjs:34,71`), paridad memoria/PostgreSQL
(`p/parity.test.mjs:26,119`), outbox (`p/outbox-delivery.test.mjs:81,100,135,223`).

## Límites conocidos

| Límite                                  | Detalle                                                                                                                                          | Estado                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| Reemplazo o parte                       | `replacesItem` es una declaración del host: una parte declarada por error deja la entrada adentro y conserva su clave; el motor no puede comprobarlo | Decidido por el dueño (L18)            |
| Clave de una entrada no entregada       | Una entrada devuelta al cliente conserva su clave mientras no se entregue ella o una salida que la reemplace                                     | Por diseño                             |
| Orden de la lista de turnos             | `listAppointments` ordena por creación, no por fecha del turno; un calendario ordena en el host                                                  | Decidido por el dueño                  |
| Filtros por plazo y páginas             | `overdue` y `maxRemainingMs` usan la hora de cada pedido: entre páginas puede entrar o salir una orden                                           | Conocido (Log L9)                      |
| Listas sin paginar                      | `history` y los demás historiales, autorizaciones, ejecuciones, materiales y notas devuelven todo                                                | Conocido (Log L9, costo del historial) |
| Sin consulta de ingreso                 | Hay `intakeHistory` y filtro `intakeId`, no `getIntake`                                                                                          | Conocido                               |
| Preventivo de a un plan                 | No hay operación de "generar todo lo vencido"                                                                                                    | Por diseño                             |
| Rol `erp_outbox_coordinator` compartido | WorkOrder tolera la creación concurrente; las migraciones de Treasury, Warranty y Billing no: migrar dos a la vez en una base nueva puede fallar | Fuera de T9 (Log L15)                  |
| Claves idempotentes                     | Vencen a los 30 días pero nadie las borra                                                                                                        | Responsabilidad del host               |
| Adaptador en memoria                    | Para tests: no persiste ni restringe escrituras en `runRead`                                                                                     | Por diseño                             |
| Rendimiento                             | No hay benchmarks ni pruebas de carga                                                                                                            | Sin medir                              |
| Disponibilidad de una salida de origen  | El motor no comprueba que la orden de origen esté cerrada ni que la cosa siga en el taller (sin entregar, o reingresada): lo controla el host antes de encadenar | Decidido por el dueño: del host |
| Integraciones                           | Warranty, Inventory, Billing y Catalog son contratos documentados, sin prueba de punta a punta                                                   | Del host                               |

## Pendientes

| Pendiente                     | Detalle                                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Revisión nativa de T9.7–T9.13 | No hubo (en T9.7 y T9.8, por `managed_assets_outdated`, Log L15); el tablero registra revisión Codex                    |
| Costo entre salidas           | Repartir el costo de una entrada requiere una operación de Valuation que no se verificó que exista; se planifica aparte |
| Rol del outbox                | Igualar el tratamiento de la carrera en Treasury, Warranty y Billing                                                    |
| Merge y publicación           | PRs apiladas desde #125; versiones `0.1.0` sin publicar                                                                 |

## Decisiones del dueño

- Entregar una salida que reemplaza a sus entradas borra sus claves: el equipo salió del taller.
  Entregar una parte no (L18).
- Una línea que queda `done` o `cancelled` corta sus cronómetros abiertos.
- Los turnos se listan por orden de creación.

## El host debe

1. Autorizar cada comando y armar el `CompanyScope`; controlar garantía y permiso antes de reabrir.
   Registrar el reingreso de lo entregado que vuelve (`recordReentry`).
   Antes de encadenar, comprobar que la orden de origen esté cerrada y la cosa siga en el taller.
2. Inyectar el reloj único y un `SecretCipher` real.
3. Migrar con el rol dueño y correr la aplicación con los permisos mínimos, sin `BYPASSRLS`.
4. Consumir el outbox con inbox durable: stock, Warranty, facturación y avisos.
5. Programar el preventivo y la purga de claves idempotentes.
